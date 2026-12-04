import { beforeEach, describe, expect, it, vi } from "vitest";
import { WithdrawalsController } from "./withdrawals.controller";

describe("WithdrawalsController", () => {
  const service = {
    create: vi.fn(),
    listForUser: vi.fn(),
    getForUser: vi.fn(),
    cancelConfirm: vi.fn(),
  };
  const user = { userId: "u1" } as never;
  let controller: WithdrawalsController;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new WithdrawalsController(service as never);
  });

  it("creates for the authenticated user only, ignoring extra body fields", async () => {
    service.create.mockResolvedValue({ id: "w1" });
    const body = {
      amountCents: 1000,
      requestId: "7d9f2f0e-8c42-4b6e-9d0a-1f6b7a3c5e11",
      userId: "attacker",
    };

    const res = await controller.create(user, body as never);

    expect(res).toEqual({ id: "w1" });
    expect(service.create).toHaveBeenCalledWith("u1", {
      amountCents: 1000,
      requestId: "7d9f2f0e-8c42-4b6e-9d0a-1f6b7a3c5e11",
    });
  });

  it("lists for the authenticated user", async () => {
    service.listForUser.mockResolvedValue([{ id: "w1" }]);

    expect(await controller.list(user)).toEqual({ items: [{ id: "w1" }] });
    expect(service.listForUser).toHaveBeenCalledWith("u1");
  });

  it("gets by id scoped to the authenticated user", async () => {
    service.getForUser.mockResolvedValue({ id: "w1" });

    expect(await controller.get(user, "w1")).toEqual({ id: "w1" });
    expect(service.getForUser).toHaveBeenCalledWith("u1", "w1");
  });

  it("cancels confirmation scoped to the authenticated user (ADR-0024)", async () => {
    service.cancelConfirm.mockResolvedValue({ id: "w1", cancelling: true });

    expect(await controller.cancel(user, "w1")).toEqual({
      id: "w1",
      cancelling: true,
    });
    expect(service.cancelConfirm).toHaveBeenCalledWith("u1", "w1");
  });
});
