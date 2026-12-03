import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateRegistrationDto } from "./create-registration.dto";

async function validateOf(payload: unknown) {
  return validate(plainToInstance(CreateRegistrationDto, payload));
}

async function errorsOf(payload: unknown) {
  const errors = await validateOf(payload);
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

  it("rejects a name longer than 32 with the Chinese message", async () => {
    const errors = await validateOf({
      activityId: "act1",
      phone: "13800138000",
      name: "名".repeat(33),
    });
    expect(errors.map((e) => e.property)).toEqual(["name"]);
    expect(errors[0].constraints?.maxLength).toBe("姓名最长 32 个字符");
  });

  it("accepts a 32-char name with surrounding spaces (length checked after trim)", async () => {
    expect(
      await errorsOf({
        activityId: "act1",
        phone: "13800138000",
        name: `  ${"名".repeat(32)}  `,
      }),
    ).toEqual([]);
  });

  it("still requires a mainland phone", async () => {
    expect(await errorsOf({ activityId: "act1", phone: "123" })).toEqual([
      "phone",
    ]);
  });
});
