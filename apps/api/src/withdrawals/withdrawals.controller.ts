import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import {
  CurrentUser,
  type CurrentUserPayload,
} from "../common/decorators/current-user.decorator";
import { UserJwtGuard } from "../common/guards/user-jwt.guard";
import { CreateWithdrawalDto } from "./dto/create-withdrawal.dto";
import { WithdrawalsService } from "./withdrawals.service";

@Controller("me/withdrawals")
@UseGuards(UserJwtGuard)
export class WithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Post()
  create(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: CreateWithdrawalDto,
  ) {
    // 只透传白名单字段；userId 一律取自登录态
    return this.withdrawals.create(user.userId, {
      amountCents: body.amountCents,
      requestId: body.requestId,
    });
  }

  @Get()
  async list(@CurrentUser() user: CurrentUserPayload) {
    return { items: await this.withdrawals.listForUser(user.userId) };
  }

  @Get(":id")
  get(@CurrentUser() user: CurrentUserPayload, @Param("id") id: string) {
    return this.withdrawals.getForUser(user.userId, id);
  }

  /** 撤销待确认收款（ADR-0024）；仅本人单据 */
  @Post(":id/cancel")
  cancel(@CurrentUser() user: CurrentUserPayload, @Param("id") id: string) {
    return this.withdrawals.cancelConfirm(user.userId, id);
  }
}
