package com.example.retail.service;

import com.example.retail.dto.OrderConfirmRequest;
import com.example.retail.dto.OrderConfirmResponse;
import com.example.retail.entity.Order;
import com.example.retail.event.OrderConfirmedEvent;
import com.example.retail.exception.CartEmptyException;
import com.example.retail.exception.StockShortageException;
import com.example.retail.repository.CartItemRepository;
import com.example.retail.repository.OrderRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * 注文確定サービス。
 *
 * <p>
 * カート内容を 1 TX (@conv.tx.orderConfirm) で確定する。
 * 在庫減算 → 注文番号採番 → orders INSERT → order_items loop INSERT → カートクリアの順に原子的に実行する。
 * 在庫減算は cart_items.store_id 単位で各店舗の inventory に対して実行する (multi-store inventory 整合)。
 * TX 失敗時は 422 を返す。TX 後に persistedOrder を再取得してから注文確定イベントを発行する。
 * </p>
 *
 * <p>
 * <strong>設計上の注意 (Spring AOP self-invocation):</strong>
 * TX メソッドは同一クラスからの self-invocation では AOP proxy を経由しないため {@code @Transactional} が
 * 無効化される。そのため TX 処理は専用 bean {@link OrderConfirmTransactionService} に委譲し、
 * proxy 経由で呼び出すことで TX 境界を正しく有効化している。
 * </p>
 *
 * ProcessFlow ID: order-confirm
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class OrderConfirmService {

    private final CartItemRepository cartItemRepository;
    private final OrderRepository orderRepository;
    private final ApplicationEventPublisher eventPublisher;

    /** TX 処理委譲先 bean (Spring AOP proxy 経由で呼び出すことで @Transactional を有効化)。 */
    private final OrderConfirmTransactionService orderConfirmTransactionService;

    /**
     * 注文確定実行。
     *
     * <p>カート確認画面の「注文確定」ボタン押下で起動。
     * 配送先情報を入力として受け取り、1 TX で在庫引き当て・注文登録・カートクリアを原子的に実行する。</p>
     *
     * @param request         リクエスト DTO (shippingPostalCode / shippingAddress / note / paymentMethod)
     * @param sessionCustomerId セッション顧客 ID (ambientVariables.sessionCustomerId)
     * @return 注文確定レスポンス DTO (orderId / orderNumber / totalAmount)
     *
     * ProcessFlow action: act-001
     * httpRoute: POST /api/retail/orders
     */
    public OrderConfirmResponse execute(OrderConfirmRequest request, Long sessionCustomerId) {

        // step-01: バリデーション (Bean Validation は @Valid で Controller に委譲)
        // shippingPostalCode は必須かつハイフンなし 7 桁数字
        // shippingAddress は必須 (300 文字以内)
        // paymentMethod は credit_card / bank_transfer / cod のいずれか

        // step-01a: OrderValidator.validate — retail の見本では業務の規則を持たない (何もせず ok を返す。
        // component-definition/OrderValidator)。在庫は step-06-01-a の条件つき UPDATE だけで判定し、
        // 与信・配送可否は見本の範囲の外。何もしない呼び出しはコードにしない (規則を足すときにここで呼ぶ)

        // step-02: 顧客のアクティブカートと cart_items を取得 (multi-store inventory 整合のため store 情報も JOIN)
        List<Map<String, Object>> cartItems = cartItemRepository.findActiveCartItemsWithStore(sessionCustomerId);

        // step-03: カートが空の場合は 422 を返す
        if (cartItems == null || cartItems.isEmpty()) {
            throw new CartEmptyException("カートが空です。商品をカートに追加してから注文確定してください。");
        }

        // step-04: totalAmount 計算 (unit_price_snapshot * quantity の合計)
        long totalAmount = cartItems.stream()
                .mapToLong(item -> {
                    long unitPrice = ((Number) item.get("unitPriceSnapshot")).longValue();
                    int quantity = ((Number) item.get("quantity")).intValue();
                    return unitPrice * quantity;
                })
                .sum();

        // step-05: 注文番号採番 (DB シーケンス seq_order_number から NEXTVAL)
        // @conv.numbering.orderNumber 規約: ORD-YYYY-NNNNNN
        // TX 外採番のため void (スキップ番号) は許容 (ADR-001)
        String newOrderNumber = orderRepository.nextOrderNumber();

        // step-06: 注文確定 TX (isolationLevel=READ_COMMITTED, propagation=REQUIRED, timeoutMs=10000)
        // rollbackOn: [STOCK_SHORTAGE, ORDER_NUMBER_CONFLICT]
        // TX メソッドは OrderConfirmTransactionService (別 bean) に委譲することで、
        // Spring AOP proxy 経由の呼び出しを保証し @Transactional 境界を有効化する。
        Order persistedOrder;
        try {
            persistedOrder = orderConfirmTransactionService.executeOrderConfirmTransaction(
                    request, sessionCustomerId, cartItems, totalAmount, newOrderNumber);
        } catch (StockShortageException ex) {
            // step-07 (br-07-stock): TX はロールバック済みで、カートの明細は残っている
            throw new StockShortageException(buildStockShortageMessage(sessionCustomerId));
        }

        // step-09: retail.order.confirmed イベントを発行 (TX コミット後 + persistedOrder 再取得後)
        eventPublisher.publishEvent(new OrderConfirmedEvent(
                this,
                persistedOrder.getId(),
                persistedOrder.getOrderNumber(),
                persistedOrder.getCustomerId(),
                persistedOrder.getTotalAmount()
        ));

        // step-10: 200 OK レスポンスを返す
        return new OrderConfirmResponse(
                persistedOrder.getId(),
                persistedOrder.getOrderNumber(),
                persistedOrder.getTotalAmount(),
                persistedOrder.getOrderedAt(),
                "注文が確定しました。注文番号: " + persistedOrder.getOrderNumber()
        );
    }

    /**
     * 在庫不足の文言を組み立てる (step-07-a-00 / step-07-a-00b)。
     *
     * <p>step-07-a-00: 明細と店舗ごとの在庫を突き合わせ、足りない最初の明細を 1 行読む
     * (並び順は step-02 と同じ store_code → added_at → id)。
     * step-07-a-00b: @conv.msg.stockShortage(productName, available, requested) で文言にする。
     * 読み直したときに在庫が戻っていて該当の行が無いときは @conv.msg.stockShortageUnknown。</p>
     */
    private String buildStockShortageMessage(Long sessionCustomerId) {
        // step-07-a-00 の SQL (足りない明細だけ・store_code → added_at → id の並び・LIMIT 1):
        //   SELECT p.name AS "productName", COALESCE(i.quantity_available, 0) AS "available", ci.quantity AS "requested"
        //   FROM carts c JOIN cart_items ci ON ci.cart_id = c.id JOIN products p ON p.id = ci.product_id
        //   JOIN stores s ON s.id = ci.store_id
        //   LEFT JOIN inventory i ON i.product_id = ci.product_id AND i.store_id = ci.store_id
        //   WHERE c.customer_id = ? AND c.status = 'active' AND COALESCE(i.quantity_available, 0) < ci.quantity
        //   ORDER BY s.store_code, ci.added_at, ci.id LIMIT 1
        Optional<Map<String, Object>> shortage = cartItemRepository.findFirstShortageItem(sessionCustomerId);
        if (shortage.isEmpty()) {
            // @conv.msg.stockShortageUnknown
            return "在庫が不足しています。数量を減らすか、別の商品をお選びください。";
        }
        Map<String, Object> row = shortage.get();
        // @conv.msg.stockShortage: {productName} の在庫が不足しています (在庫: {available} 個、注文: {requested} 個)。…
        return String.format("%s の在庫が不足しています (在庫: %d 個、注文: %d 個)。数量を減らすか、別の商品をお選びください。",
                row.get("productName"),
                ((Number) row.get("available")).intValue(),
                ((Number) row.get("requested")).intValue());
    }

}
