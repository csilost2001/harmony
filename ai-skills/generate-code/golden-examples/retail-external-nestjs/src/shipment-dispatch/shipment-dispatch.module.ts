// 配送指示の Module。外部システムのクライアントは目録 1 件につき 1 つ (回路の遮断の状態を共有するため、既定の singleton)。
// 写し方: templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md (#1630)
import { Module } from '@nestjs/common';
import { CarrierApiClient } from '../external/carrier-api.client';
import { ShipmentDispatchService } from './shipment-dispatch.service';
import { ShipmentNotifiedListener } from './shipment-notified.listener';

@Module({
  providers: [
    {
      provide: CarrierApiClient,
      // 目録の baseUrl は既定値。環境の値で上書きできる (試験・本番の向け先を変えるため)。鍵は @secret.carrierApiKey → CARRIER_API_KEY
      useFactory: () =>
        new CarrierApiClient({
          baseUrl: process.env.CARRIER_API_BASE_URL ?? 'https://carrier.retail.example.internal',
          apiKey: process.env.CARRIER_API_KEY ?? '',
        }),
    },
    ShipmentDispatchService,
    ShipmentNotifiedListener, // act-002 (eventSubscribe) の受け手
    // ShipmentOrderStore の実物 (Prisma) は SERVICE.md のとおりに足す
  ],
  exports: [ShipmentDispatchService],
})
export class ShipmentDispatchModule {}
