import { IsInt, IsUUID } from "class-validator";

/** 仅校验类型；金额范围/余额由 WithdrawalsService 校验并返回业务错误码 */
export class CreateWithdrawalDto {
  /** 分 */
  @IsInt()
  amountCents!: number;

  /** 客户端生成的 UUID，用于幂等 */
  @IsUUID()
  requestId!: string;
}
