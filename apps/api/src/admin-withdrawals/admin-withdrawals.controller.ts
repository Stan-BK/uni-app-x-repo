import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AdminRole } from "@prisma/client";
import { Roles } from "../common/decorators/roles.decorator";
import { AdminJwtGuard } from "../common/guards/admin-jwt.guard";
import { RolesGuard } from "../common/guards/roles.guard";
import { AdminWithdrawalsService } from "./admin-withdrawals.service";
import { ListAdminWithdrawalsQuery } from "./dto/list-admin-withdrawals.query";

/** 只读：本期不提供审核、改余额、重试或手动退款（ADR-0020） */
@Controller("admin/withdrawals")
@UseGuards(AdminJwtGuard, RolesGuard)
@Roles(AdminRole.operator, AdminRole.admin)
export class AdminWithdrawalsController {
  constructor(private readonly service: AdminWithdrawalsService) {}

  @Get()
  list(@Query() query: ListAdminWithdrawalsQuery) {
    return this.service.list({ status: query.status, limit: query.limit });
  }
}
