import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { ListAdminWithdrawalsQuery } from "./list-admin-withdrawals.query";

async function errorsOf(payload: unknown) {
  const errors = await validate(
    plainToInstance(ListAdminWithdrawalsQuery, payload),
  );
  return errors.map((e) => e.property).sort();
}

describe("ListAdminWithdrawalsQuery", () => {
  it("accepts empty query, known status and string limit", async () => {
    expect(await errorsOf({})).toEqual([]);
    expect(await errorsOf({ status: "failed", limit: "50" })).toEqual([]);
  });

  it("treats blank status as omitted", async () => {
    const dto = plainToInstance(ListAdminWithdrawalsQuery, { status: " " });
    expect(dto.status).toBeUndefined();
    expect(await validate(dto)).toEqual([]);
  });

  it("rejects unknown status and out-of-range limit", async () => {
    expect(await errorsOf({ status: "nope" })).toEqual(["status"]);
    expect(await errorsOf({ limit: "0" })).toEqual(["limit"]);
    expect(await errorsOf({ limit: "101" })).toEqual(["limit"]);
    expect(await errorsOf({ limit: "1.5" })).toEqual(["limit"]);
  });
});
