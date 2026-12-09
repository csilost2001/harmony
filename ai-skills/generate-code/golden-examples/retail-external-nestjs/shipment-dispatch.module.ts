// 配送指示の Module。外部システムのクライアントは目録 1 件につき 1 つ (回路の遮断の状態を共有するため、既定の singleton)。
// 写し方: templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md (#1630)
import { Module } from '@nestjs/common';
import { CarrierApiClient } from './src/external/carrier-api.client';
import { readSecret } from './src/external/secrets';
import { ShipmentDispatchService } from './shipment-dispatch.service';
import { ShipmentDispatchAct002Listener } from './shipment-dispatch-act-002.listener';

@Module({
  providers: [
    {
      provide: CarrierApiClient,
      useFactory: () => {
        // 鍵 (@secret.carrierApiKey) は、目録 secrets.carrierApiKey の source=env・name=CARRIER_API_KEY から読む (CARRIER_API_KEY_FILE を優先)。
        // 無ければ起動を止める (空の鍵を送り続けないため)
        const apiKey = readSecret('CARRIER_API_KEY');
        if (!apiKey) throw new Error('環境の値 CARRIER_API_KEY (か CARRIER_API_KEY_FILE。外部配送キャリア API の鍵) がありません');
        // 目録の baseUrl は既定値。環境の値で上書きできる (試験・本番の向け先を変えるため)
        return new CarrierApiClient({ baseUrl: process.env.CARRIER_API_BASE_URL ?? 'https://carrier.retail.example.internal', apiKey });
      },
    },
    ShipmentDispatchService,
    ShipmentDispatchAct002Listener, // act-002 (eventSubscribe) の受け手
    // ShipmentOrderStore の実物 (step-02 は Prisma、step-07 は OrderStatusStore.transition) は、shipment-dispatch.service.ts のコメントのとおりに足す
  ],
  exports: [ShipmentDispatchService],
})
export class ShipmentDispatchModule {}
