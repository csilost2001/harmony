// act-001 の入力 (inputs[]) の DTO。実物は SERVICE.md のとおり class-validator の DTO にする (この見本では検査の飾りを省いた)
export class ShipmentDispatchRequestDto {
  orderId!: number;
  carrierId!: string;
  preferredDate?: string;
  timeSlot?: string;
}
