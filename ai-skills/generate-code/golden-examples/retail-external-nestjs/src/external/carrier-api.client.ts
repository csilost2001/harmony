// 外部配送キャリア API のクライアント (外部システムの目録 1 件 = 1 つ)。
// 生成元: examples/retail/harmony/process-flows/shipment-dispatch.json
//   context.catalogs.externalSystems.carrierApi (baseUrl・auth・timeoutMs・retryPolicy)
//   act-001 step-05 (kind=externalSystem: httpCall・idempotencyKey・timeoutMs・circuitBreaker・successCriteria)
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md (#1630)
//
// フレームワークに依存しない (NestJS への登録は shipment-dispatch.module.ts の useFactory)。
// 鍵 (@secret.carrierApiKey。目録 secrets の source=env・name=CARRIER_API_KEY) は Module が読んで渡す。ログに出さない。
import { CircuitBreaker, callExternal, joinUrl, type Outcome } from './external-call';

/** step-05 のキャリアの応答 (成功のとき)。step-06・step-10 が trackingNumber・estimatedDelivery を読む */
export interface CarrierShipmentResult {
  trackingNumber: string;
  estimatedDelivery?: string;
}

/** step-05 の httpCall.body。undefined の項目 (preferredDate・timeSlot の省略) は送らない */
export interface DispatchShipmentRequest {
  carrierId: string;
  orderNumber: string;
  shippingAddress: string;
  preferredDate?: string;
  timeSlot?: string;
}

export interface CarrierApiOptions {
  /** 目録の baseUrl。環境の値 CARRIER_API_BASE_URL で上書きする (試験では偽の相手に向ける) */
  baseUrl: string;
  /** @secret.carrierApiKey */
  apiKey: string;
  /** 試験で短くするため。既定は設計の値 */
  timeoutMs?: number;
  initialDelayMs?: number;
  breakerTimeoutMs?: number;
}

export class CarrierApiClient {
  // step-05 の circuitBreaker (failureThreshold 5・timeout 30000・halfOpenMaxCalls 1)。目録 1 件につき 1 つを共有する
  private readonly breaker: CircuitBreaker;

  constructor(private readonly options: CarrierApiOptions) {
    this.breaker = new CircuitBreaker({ failureThreshold: 5, timeout: options.breakerTimeoutMs ?? 30000, halfOpenMaxCalls: 1 });
  }

  get circuitState() {
    return this.breaker.state;
  }

  /** step-05: POST /v1/shipments。成功は 201 だけ (successCriteria: $statusCode == 201) */
  dispatchShipment(body: DispatchShipmentRequest, idempotencyKey: string): Promise<Outcome<CarrierShipmentResult>> {
    return callExternal<CarrierShipmentResult>(
      {
        method: 'POST',
        url: joinUrl(this.options.baseUrl, '/v1/shipments'), // baseUrl のパスを捨てない (new URL(path, base) は捨てる)
        // 目録の auth: kind=apiKey・headerName=X-Carrier-API-Key・tokenRef=@secret.carrierApiKey
        headers: { 'X-Carrier-API-Key': this.options.apiKey },
        body,
        timeoutMs: this.options.timeoutMs ?? 15000, // step-05 の timeoutMs (目録の 15000 より工程が優先)
        // 目録の retryPolicy (maxAttempts 2・exponential・1000ms)。POST なので idempotencyKey があるときだけ再試行する
        retry: { maxAttempts: 2, backoff: 'exponential', initialDelayMs: this.options.initialDelayMs ?? 1000 },
        idempotencyKey, // step-05 の idempotencyKey (@order.orderNumber)
        // successCriteria: [{ type: simple, expression: "$statusCode == 201" }]
        isSuccess: (status) => status === 201,
      },
      this.breaker,
    );
  }
}
