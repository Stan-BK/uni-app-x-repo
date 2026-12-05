<template>
  <view class="page page-l2">
    <view class="summary card">
      <view class="summary-main">
        <text class="summary-label">可用余额</text>
        <view class="summary-amount">
          <text class="summary-currency">¥</text>
          <text class="summary-figure">{{ availableDisplay }}</text>
        </view>
      </view>
      <view class="summary-side">
        <text class="summary-label">提现中</text>
        <text class="summary-withdrawing">¥{{ withdrawingDisplay }}</text>
      </view>
    </view>

    <view class="form card">
      <text class="form-title">提现金额（元）</text>
      <view class="amount-row">
        <text class="amount-currency">¥</text>
        <input
          class="amount-input"
          type="digit"
          :value="amountInput"
          :placeholder="placeholder"
          placeholder-class="placeholder"
          maxlength="10"
          @input="onAmountInput"
        />
      </view>
      <text v-if="preview" class="preview">
        手续费 ¥{{ formatYuan(preview.feeCents) }}，预计到账 ¥{{ formatYuan(preview.payoutCents) }}
      </text>
      <text class="hint">
        提现手续费为提现金额的 6‰，最低 0.1 元；
      </text>
      <text class="hint">
        到账金额 = 提现金额 − 手续费；
      </text>
      <text class="hint">
        每日不限提现次数，额度以可用余额为准，单笔提现 1 ～ 200 元，申请提现后约24小时内到账；
      </text>
      <button
        class="ed-btn"
        style="margin-top: 4rpx;"
        hover-class="none"
        :disabled="submitting"
        @click="submit"
      >
        {{ submitting ? "提交中…" : "提现" }}
      </button>
    </view>

    <text class="section-title">提现记录</text>
    <view v-if="loading && !loaded" class="state">加载中…</view>
    <view v-else-if="loadError && !loaded" class="state empty">
      <text class="empty-title">{{ loadError }}</text>
      <button class="ed-btn" hover-class="none" @click="load">重试</button>
    </view>
    <view v-else-if="!rows.length" class="state empty">
      <text class="empty-title">暂无提现记录</text>
    </view>
    <view v-else class="list">
      <view v-for="item in rows" :key="item.id" class="row card">
        <view class="row-top">
          <text class="row-amount">¥{{ formatYuan(item.amountCents) }}</text>
          <text class="row-status" :class="'status-' + item.status">
            {{ rowStatusLabel(item) }}
          </text>
        </view>
        <text class="row-meta">{{ formatTime(item.createdAt) }}</text>
        <text v-if="item.feeCents > 0" class="row-meta">
          手续费 ¥{{ formatYuan(item.feeCents) }} · 到账 ¥{{ formatYuan(item.payoutCents) }}
        </text>
        <text v-if="item.failReason" class="row-meta reason">
          退回原因：{{ item.failReason }}
        </text>
        <view v-if="item.canConfirm" class="action-row">
          <button
            class="ed-btn ed-btn-secondary action-btn"
            hover-class="none"
            :disabled="confirmingId === item.id"
            @click="cancelReceipt(item.id)"
          >
            取消确认收款
          </button>
          <button
            class="ed-btn action-btn"
            hover-class="none"
            :disabled="confirmingId === item.id"
            @click="confirmReceipt(item.id)"
          >
            去确认收款
          </button>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { onShow } from "@dcloudio/uni-app";
import {
  WITHDRAW_MAX_CENTS,
  WITHDRAW_MIN_CENTS,
  WITHDRAWAL_STATUS_LABEL,
  WithdrawalStatusCode,
  withdrawFeeCents,
  withdrawPayoutCents,
  type WithdrawalItem,
} from "@activity/shared";
import { getWallet } from "@/api/wallet";
import {
  cancelWithdrawal,
  createWithdrawal,
  getWithdrawal,
  listWithdrawals,
} from "@/api/withdrawals";
import {
  launchMerchantTransfer,
  type MerchantTransferOutcome,
} from "@/utils/merchant-transfer";
import { ApiError } from "@/utils/request";
import { uuidV4 } from "@/utils/uuid";
import {
  formatYuan,
  parseYuanToCents,
  validateAmountCents,
  withdrawalErrorText,
} from "@/utils/withdrawal";

/** 列表只保留展示字段；微信 package 不落入页面状态，仅在拉起确认页时临时使用 */
type WithdrawalRow = Omit<WithdrawalItem, "package"> & { canConfirm: boolean };

const availableCents = ref(0);
const withdrawingCents = ref(0);
const walletLoaded = ref(false);
const rows = ref<WithdrawalRow[]>([]);
const loading = ref(false);
const loaded = ref(false);
const loadError = ref("");
const amountInput = ref("");
const submitting = ref(false);
const confirmingId = ref("");

/**
 * 同一次用户尝试的幂等键：请求结果未知（网络失败）时，同金额重试复用同一个 requestId，
 * 服务端按 (userId, requestId) 去重，不会重复扣款。拿到服务端明确响应后清空。
 */
let pendingAttempt: { cents: number; requestId: string } | null = null;
let loadGen = 0;

const availableDisplay = computed(() =>
  walletLoaded.value ? formatYuan(availableCents.value) : "--",
);
const withdrawingDisplay = computed(() =>
  walletLoaded.value ? formatYuan(withdrawingCents.value) : "--",
);
const placeholder = "请输入提现金额";

/** 输入金额合法（1 ～ 200 元）时的手续费与到账预览；服务端为准 */
const preview = computed(() => {
  const cents = parseYuanToCents(amountInput.value);
  if (cents === null || cents < WITHDRAW_MIN_CENTS || cents > WITHDRAW_MAX_CENTS) {
    return null;
  }
  return {
    feeCents: withdrawFeeCents(cents),
    payoutCents: withdrawPayoutCents(cents),
  };
});

/** 撤销受理后仍属 transferring，但对用户展示为「撤销中」（ADR-0024） */
function rowStatusLabel(item: WithdrawalRow): string {
  if (item.cancelling) return "撤销中";
  return statusLabel(item.status);
}

function statusLabel(status: string): string {
  return (
    WITHDRAWAL_STATUS_LABEL[status as keyof typeof WITHDRAWAL_STATUS_LABEL] ??
    status
  );
}

function formatTime(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function toRow(item: WithdrawalItem): WithdrawalRow {
  const { package: pkg, ...rest } = item;
  return {
    ...rest,
    canConfirm: item.status === WithdrawalStatusCode.Transferring && pkg !== null,
  };
}

function onAmountInput(e: Event) {
  amountInput.value =
    (e as unknown as { detail?: { value?: string } }).detail?.value ?? "";
}

async function load() {
  loadGen += 1;
  const gen = loadGen;
  loading.value = true;
  loadError.value = "";
  try {
    const [wallet, list] = await Promise.all([getWallet(), listWithdrawals()]);
    if (gen !== loadGen) return;
    availableCents.value = wallet.availableCents;
    withdrawingCents.value = wallet.withdrawingCents;
    walletLoaded.value = true;
    rows.value = (list.items ?? []).map(toRow);
    loaded.value = true;
  } catch (e) {
    if (gen !== loadGen) return;
    loadError.value = withdrawalErrorText(e, "加载失败");
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

function toastForTransfer(outcome: MerchantTransferOutcome) {
  switch (outcome) {
    case "success":
      uni.showToast({ title: "已确认，等待到账", icon: "none" });
      break;
    case "cancel":
      uni.showToast({ title: "未确认收款，可在记录中继续", icon: "none" });
      break;
    case "unsupported":
      uni.showToast({ title: "当前微信版本不支持，请升级后重试", icon: "none" });
      break;
    case "fail":
      uni.showToast({ title: "拉起确认收款失败，可在记录中重试", icon: "none" });
      break;
  }
}

async function submit() {
  if (submitting.value) return;
  const cents = parseYuanToCents(amountInput.value);
  const hint = validateAmountCents(cents, availableCents.value);
  if (hint || cents === null) {
    uni.showToast({ title: hint ?? "请输入正确的金额", icon: "none" });
    return;
  }
  if (!pendingAttempt || pendingAttempt.cents !== cents) {
    pendingAttempt = { cents, requestId: uuidV4() };
  }
  const attempt = pendingAttempt;
  submitting.value = true;
  try {
    const item = await createWithdrawal({
      amountCents: cents,
      requestId: attempt.requestId,
    });
    pendingAttempt = null;
    amountInput.value = "";
    if (item.status === WithdrawalStatusCode.Transferring && item.package) {
      toastForTransfer(await launchMerchantTransfer(item.package));
    } else if (item.status === WithdrawalStatusCode.Creating) {
      uni.showToast({ title: "提现处理中，请稍后在记录中查看", icon: "none" });
    }
    await load();
  } catch (err) {
    if (err instanceof ApiError) {
      // 服务端已明确拒绝，下次是新的尝试
      pendingAttempt = null;
      uni.showToast({ title: withdrawalErrorText(err), icon: "none" });
    } else {
      // 网络类失败：结果未知，保留 requestId，再次提交走幂等
      uni.showToast({
        title: "网络异常，请稍后再次提交（不会重复扣款）",
        icon: "none",
      });
    }
  } finally {
    submitting.value = false;
  }
}

/** 取消确认收款（ADR-0024）：二次确认后撤销；余额在微信确认 CANCELLED 后退回 */
function cancelReceipt(id: string) {
  if (confirmingId.value) return;
  uni.showModal({
    title: "取消确认收款",
    content: "取消后金额将退回可用余额，确定取消吗？",
    confirmText: "确定取消",
    cancelText: "再想想",
    success: (res) => {
      if (res.confirm) void doCancelReceipt(id);
    },
  });
}

async function doCancelReceipt(id: string) {
  confirmingId.value = id;
  try {
    await cancelWithdrawal(id);
    uni.showToast({ title: "已提交取消，处理中", icon: "none" });
  } catch (err) {
    uni.showToast({ title: withdrawalErrorText(err, "操作失败"), icon: "none" });
  } finally {
    confirmingId.value = "";
    await load();
  }
}

/** 待确认记录：取最新详情，仅当仍有 package 时重新拉起确认页 */
async function confirmReceipt(id: string) {
  if (confirmingId.value) return;
  confirmingId.value = id;
  try {
    const fresh = await getWithdrawal(id);
    if (fresh.status === WithdrawalStatusCode.Transferring && fresh.package) {
      toastForTransfer(await launchMerchantTransfer(fresh.package));
    } else {
      uni.showToast({ title: "当前无需确认", icon: "none" });
    }
    await load();
  } catch (err) {
    uni.showToast({ title: withdrawalErrorText(err, "操作失败"), icon: "none" });
  } finally {
    confirmingId.value = "";
  }
}

onShow(() => {
  void load();
});
</script>

<style scoped lang="scss">
.card {
  background: $ed-color-surface;
  border-radius: $ed-radius-card;
  border: 1rpx solid $ed-color-border;
}

.summary {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  margin-top: 16rpx;
  padding: $ed-space-card;
}

.summary-main {
  flex: 1;
  min-width: 0;
}

.summary-label {
  display: block;
  font-size: 22rpx;
  color: $ed-color-text-secondary;
}

.summary-amount {
  display: flex;
  align-items: baseline;
  margin-top: 8rpx;
  color: $ed-color-text;
}

.summary-currency {
  margin-right: 4rpx;
  font-size: 28rpx;
  font-weight: 700;
}

.summary-figure {
  font-size: 56rpx;
  font-weight: 700;
  line-height: 1;
}

.summary-side {
  text-align: right;
  flex-shrink: 0;
  padding-left: 24rpx;
}

.summary-withdrawing {
  display: block;
  margin-top: 10rpx;
  font-size: 32rpx;
  font-weight: 700;
  color: $ed-color-brand;
}

.form {
  margin-top: 16rpx;
  padding: $ed-space-card;
}

.form-title {
  display: block;
  font-size: 26rpx;
  color: $ed-color-text-muted;
}

.amount-row {
  display: flex;
  align-items: center;
  margin: 16rpx 0 8rpx;
}

.amount-currency {
  margin-right: 8rpx;
  font-size: 40rpx;
  font-weight: 700;
  color: $ed-color-text;
}

.amount-input {
  flex: 1;
  min-width: 0;
  height: 80rpx;
  font-size: 44rpx;
  font-weight: 700;
  color: $ed-color-text;
}

.placeholder {
  font-size: 26rpx;
  font-weight: 400;
  color: $ed-color-text-secondary;
}

.preview {
  display: block;
  padding: 0 0 8rpx;
  font-size: 24rpx;
  color: $ed-color-brand-strong;
}

.hint {
  display: block;
  padding: 4rpx 0 0rpx;
  margin-bottom: 4rpx;
  font-size: 22rpx;
  color: $ed-color-text-secondary;
  line-height: 1.5;
}

.section-title {
  display: block;
  margin: 32rpx 0 8rpx;
  font-size: 28rpx;
  font-weight: 700;
  color: $ed-color-text;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
  margin-top: 16rpx;
}

.row {
  padding: $ed-space-card;
}

.row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.row-amount {
  font-size: 32rpx;
  font-weight: 700;
  color: $ed-color-text;
}

.row-status {
  font-size: 24rpx;
  color: $ed-color-text-secondary;
}

.row-status.status-transferring,
.row-status.status-creating {
  color: $ed-color-brand;
}

.row-status.status-succeeded {
  color: $ed-color-brand-strong;
}

.row-meta {
  display: block;
  margin-top: 8rpx;
  font-size: 22rpx;
  color: $ed-color-text-secondary;
}

.action-row {
  display: flex;
  gap: 16rpx;
  margin-top: 20rpx;
}

.action-btn {
  flex: 1;
  margin: 0;
  height: 72rpx;
  line-height: 72rpx;
}

.state {
  padding: 80rpx 0;
  text-align: center;
  color: $ed-color-text-muted;
  font-size: 28rpx;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.empty-title {
  font-size: 32rpx;
  color: $ed-color-text;
  font-weight: 700;
  margin-bottom: 24rpx;
}

.empty .ed-btn {
  width: auto;
  margin: 0;
}
</style>
