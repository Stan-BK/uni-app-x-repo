import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateRegistrationDto } from "./create-registration.dto";

async function errorsOf(payload: unknown) {
  const errors = await validate(plainToInstance(CreateRegistrationDto, payload));
  return errors.map((e) => e.property).sort();
}

describe("CreateRegistrationDto", () => {
  it("accepts activityId and phone without name", async () => {
    expect(
      await errorsOf({ activityId: "act1", phone: "13800138000" }),
    ).toEqual([]);
  });

  it("accepts a blank name", async () => {
    expect(
      await errorsOf({ activityId: "act1", phone: "13800138000", name: "  " }),
    ).toEqual([]);
  });

  it("rejects a name longer than 32", async () => {
    expect(
      await errorsOf({
        activityId: "act1",
        phone: "13800138000",
        name: "名".repeat(33),
      }),
    ).toEqual(["name"]);
  });

  it("still requires a mainland phone", async () => {
    expect(await errorsOf({ activityId: "act1", phone: "123" })).toEqual([
      "phone",
    ]);
  });
});
