import { Transform } from "class-transformer";
import { IsIn, IsInt, IsOptional, Max, Min } from "class-validator";
import { WithdrawalStatusCode } from "@activity/shared";

function emptyToUndefined({ value }: { value: unknown }) {
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

/** 无分页：仅状态筛选与条数上限（最多 100，默认 100） */
export class ListAdminWithdrawalsQuery {
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsIn(Object.values(WithdrawalStatusCode))
  status?: string;

  @Transform(({ value }) => {
    const v = emptyToUndefined({ value });
    return typeof v === "string" ? Number(v) : v;
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
