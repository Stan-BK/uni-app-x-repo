/**
 * 活动结算金额（ADR-0023）：平台不再按活动抽成。
 * 净额 = 实收 − 已退。feeCents 保留结算单字段语义，恒为 0。
 */
export function settlementAmounts(grossCents: number, refundedCents: number) {
  const collectedCents = grossCents - refundedCents;
  return {
    collectedCents,
    feeCents: 0,
    netCents: collectedCents,
  };
}
