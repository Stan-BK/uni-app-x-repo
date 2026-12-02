import { GUARDS_METADATA } from "@nestjs/common/constants";
import { AdminRole } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES_KEY } from "../common/decorators/roles.decorator";
import { AdminJwtGuard } from "../common/guards/admin-jwt.guard";
import { RolesGuard } from "../common/guards/roles.guard";
import { AdminWithdrawalsController } from "./admin-withdrawals.controller";

describe("AdminWithdrawalsController", () => {
  const service = { list: vi.fn() };
  let controller: AdminWithdrawalsController;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new AdminWithdrawalsController(service as never);
  });

  it("is protected by the admin JWT + roles guards for operator/admin", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminWithdrawalsController)).toEqual([
      AdminJwtGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, AdminWithdrawalsController)).toEqual([
      AdminRole.operator,
      AdminRole.admin,
    ]);
  });

  it("is read-only: exposes only the list handler", () => {
    const handlers = Object.getOwnPropertyNames(
      AdminWithdrawalsController.prototype,
    ).filter((name) => name !== "constructor");
    expect(handlers).toEqual(["list"]);
  });

  it("passes status and limit to the service", async () => {
    service.list.mockResolvedValue({ items: [] });

    const res = await controller.list({ status: "failed", limit: 20 });

    expect(res).toEqual({ items: [] });
    expect(service.list).toHaveBeenCalledWith({ status: "failed", limit: 20 });
  });
});
