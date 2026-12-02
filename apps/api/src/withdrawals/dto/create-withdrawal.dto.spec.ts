import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CreateWithdrawalDto } from "./create-withdrawal.dto";

async function errorsOf(payload: unknown) {
  const errors = await validate(plainToInstance(CreateWithdrawalDto, payload));
  return errors.map((e) => e.property).sort();
}

describe("CreateWithdrawalDto", () => {
  it("accepts an integer amount and a UUID requestId", async () => {
    expect(
      await errorsOf({ amountCents: 1000, requestId: randomUUID() }),
    ).toEqual([]);
  });

  it("leaves range validation to the service", async () => {
    expect(await errorsOf({ amountCents: 1, requestId: randomUUID() })).toEqual(
      [],
    );
    expect(
      await errorsOf({ amountCents: 9_999_999, requestId: randomUUID() }),
    ).toEqual([]);
  });

  it("rejects non-integer or non-number amounts", async () => {
    expect(
      await errorsOf({ amountCents: 10.5, requestId: randomUUID() }),
    ).toEqual(["amountCents"]);
    expect(
      await errorsOf({ amountCents: "1000", requestId: randomUUID() }),
    ).toEqual(["amountCents"]);
    expect(await errorsOf({ requestId: randomUUID() })).toEqual(["amountCents"]);
  });

  it("rejects a non-UUID or missing requestId", async () => {
    expect(await errorsOf({ amountCents: 1000, requestId: "abc" })).toEqual([
      "requestId",
    ]);
    expect(await errorsOf({ amountCents: 1000 })).toEqual(["requestId"]);
  });
});
