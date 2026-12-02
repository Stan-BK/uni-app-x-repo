<template>
  <view class="page page-l1">
    <EdPageBg />
    <view
      class="profile card"
      hover-class="none"
      @click="onProfileTap"
    >
      <view class="profile-head">
        <image
          v-if="user.me?.avatarUrl"
          class="avatar"
          :src="user.me.avatarUrl"
          mode="aspectFill"
        />
        <view v-else class="avatar avatar-fallback">
          <view class="avatar-head" />
          <view class="avatar-body" />
        </view>
        <view class="profile-meta">
          <text class="nickname">{{
            user.isLoggedIn ? user.me?.nickname || "微信用户" : "未登录"
          }}</text>
          <text class="profile-sub">{{
            user.isLoggedIn ? "微信账号" : "点击登录微信账号"
          }}</text>
          <text
            v-if="user.isLoggedIn && user.me && !user.canPublish"
            class="msg"
          >发布权限已关闭</text>
        </view>
      </view>
      <view v-if="user.isLoggedIn" class="wallet">
        <view class="wallet-main" hover-class="none" @click.stop="goWallet('ledger')">
          <text class="wallet-label">可用余额</text>
          <view class="wallet-amount">
            <text class="wallet-currency">¥</text>
            <text class="wallet-figure">{{ availableDisplay }}</text>
          </view>
        </view>
        <view class="wallet-side" hover-class="none" @click.stop="goWallet('pending')">
          <text class="wallet-label">待结算</text>
          <text class="wallet-pending">{{ pendingDisplay }}</text>
        </view>
      </view>
    </view>
    <view v-if="user.isLoggedIn" class="entry-row">
      <view class="entry entry-secondary" hover-class="none" @click="goOrganizerMine">
        <view class="ico ico-list" />
        <text>我的活动</text>
      </view>
      <view class="entry entry-primary" hover-class="none" @click="goCommunityMine">
        <view class="ico ico-post" />
        <text>我的动态</text>
      </view>
      <view class="entry entry-tertiary" hover-class="none" @click="goProfile">
        <view class="ico ico-person" />
        <text>我的信息</text>
      </view>
    </view>

    <text class="section-title block">我的报名</text>
    <view v-if="loading && !items.length" class="state">加载中…</view>
    <view v-else-if="!user.isLoggedIn" class="state empty">
      <text class="empty-title">登录后查看报名</text>
      <text class="empty-desc">点击上方头像区域，使用微信账号登录</text>
    </view>
    <view v-else-if="!items.length" class="state empty">
      <text class="empty-title">还没有报名记录</text>
      <text class="empty-desc">去首页看看近期活动吧</text>
      <button class="ed-btn" @click="goHome">浏览活动</button>
    </view>
    <view v-else class="list">
      <ActivityListCard
        v-for="item in items"
        :key="item.id"
        :cover-url="coverSrc(item)"
        :title="item.activity?.title || '活动'"
        :time-text="formatActivityTime(item.activity?.startAt)"
        :place="item.activity?.place"
        :show-actions="canPay(item) || canCheckIn(item) || canCancel(item)"
        @click="goDetail(item)"
      >
        <template #foot>
          <text
            class="status ed-tag"
            :class="registrationTagClass(item)"
          >{{ registrationLabel(item) }}</text>
        </template>
        <template #actions>
          <button
            v-if="canPay(item)"
            class="pay-btn ed-btn"
            hover-class="none"
            :loading="payingId === item.id"
            :disabled="payingId === item.id"
            @click.stop="onPay(item)"
          >
            去支付
          </button>
          <view
            v-if="canCheckIn(item)"
            class="ed-btn-link alc-action-link"
            @click.stop="goCheckInCode(item)"
          >签到码</view>
          <view
            v-if="canCancel(item)"
            class="ed-btn-link alc-action-link"
            @click.stop="onCancel(item)"
          >取消报名</view>
        </template>
      </ActivityListCard>
    </view>
    <EdTabBar />
  </view>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { onShow } from "@dcloudio/uni-app";
import EdTabBar from "@/components/ed-tab-bar/ed-tab-bar.vue";
import EdPageBg from "@/components/ed-page-bg/ed-page-bg.vue";
import ActivityListCard from "@/components/activity-list-card/activity-list-card.vue";
import {
  cancelRegistration,
  createRegistration,
  listMyRegistrations,
  type Registration,
} from "@/api/registrations";
import { getWallet } from "@/api/wallet";
import { useUserStore } from "@/stores/user";
import {
  isRegistrationPaymentConfirmed,
  launchWechatRegistrationPay,
  REGISTRATION_PAYMENT_PENDING_CONFIRM_TOAST,
  syncAfterPaymentSheet,
} from "@/utils/registration-payment";
import { formatActivityTime } from "@/utils/format-activity-time";
import {
  consumeMinePageDirty,
  markMinePageDirty,
} from "@/utils/mine-page-dirty";
import { ApiError } from "@/utils/request";

const STATUS_LABEL: Record<string, string> = {
  pending: "待确认",
  pending_payment: "待支付",
  confirmed: "已确认",
  cancelled: "已取消",
  waitlist: "候补中",
};

const user = useUserStore();
const loading = ref(false);
const pendingDisplay = ref("--");
const availableDisplay = ref("--");
let walletGen = 0;
/** 首次拉完（含空列表）后，纯返回不再因 items.length===0 重拉 */
let pageHydrated = false;
const items = ref<Registration[]>([]);
const busy = ref(false);
const payingId = ref("");

function walletHasValue() {
  return availableDisplay.value !== "--" || pendingDisplay.value !== "--";
}

function coverSrc(item: Registration) {
  return item.activity?.coverUrl?.trim() ?? "";
}

function statusLabel(status: string) {
  return STATUS_LABEL[status] ?? status;
}

function statusTagClass(status: string) {
  if (status === "confirmed") return "ed-tag-confirmed";
  if (status === "pending_payment") return "ed-tag-pending";
  if (status === "pending") return "ed-tag-pending";
  if (status === "waitlist") return "ed-tag-waitlist";
  if (status === "cancelled") return "ed-tag-muted";
  return "ed-tag-muted";
}

/** 活动 closing 且报名已确认：退款正在处理（ADR-0019） */
function isRefunding(item: Registration): boolean {
  return item.status === "confirmed" && item.activity?.lifecycle === "closing";
}

function registrationLabel(item: Registration) {
  return isRefunding(item) ? "退款处理中" : statusLabel(item.status);
}

function registrationTagClass(item: Registration) {
  return isRefunding(item) ? "ed-tag-pending" : statusTagClass(item.status);
}

function canPay(item: Registration): boolean {
  return item.status === "pending_payment" && activityNotEnded(item);
}

function activityNotEnded(item: Registration): boolean {
  const a = item.activity;
  if (!a) return false;
  if (a.lifecycle === "closing") return false;
  if (a.displayStatus !== "ended") return true;
  if (a.endAt && new Date(a.endAt).getTime() > Date.now()) return true;
  return false;
}

function canCancel(item: Registration): boolean {
  if (item.status !== "confirmed" || !activityNotEnded(item)) return false;
  return item.activity?.allowUserCancel !== false;
}

function canCheckIn(item: Registration): boolean {
  return item.status === "confirmed" && activityNotEnded(item);
}

function goCheckInCode(item: Registration) {
  uni.navigateTo({
    url: `/pages/mine/check-in-code?registrationId=${encodeURIComponent(item.id)}`,
  });
}

function errMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || "请求失败";
  return err instanceof Error ? err.message : "请求失败";
}

/** silent：已有列表时后台刷新，避免 loading 闪屏 */
async function loadRegistrations(opts: { silent?: boolean } = {}) {
  if (!user.isLoggedIn) {
    items.value = [];
    loading.value = false;
    pageHydrated = false;
    return;
  }
  if (!opts.silent) loading.value = true;
  try {
    const res = await listMyRegistrations({ pageSize: 50 });
    items.value = res.items ?? [];
    pageHydrated = true;
  } catch (e) {
    markMinePageDirty();
    if (!opts.silent) items.value = [];
    uni.showToast({ title: errMessage(e), icon: "none" });
  } finally {
    loading.value = false;
  }
}

async function onPay(item: Registration) {
  if (payingId.value) return;
  payingId.value = item.id;
  try {
    const result = await createRegistration({
      activityId: item.activityId,
      name: item.name,
      phone: item.phone,
    });
    if (
      isRegistrationPaymentConfirmed({
        status: result.status,
        paymentStatus: result.paymentStatus,
      })
    ) {
      uni.showToast({ title: "支付成功", icon: "success" });
      await loadRegistrations({ silent: true });
      return;
    }
    if (!result.pay) {
      uni.showToast({ title: "暂无法拉起支付", icon: "none" });
      await loadRegistrations({ silent: true });
      return;
    }
    const payResult = await launchWechatRegistrationPay(result.pay);
    if (payResult === "cancel") {
      uni.showToast({ title: "待支付", icon: "none" });
      await loadRegistrations({ silent: true });
      return;
    }
    if (payResult === "fail") {
      uni.showToast({ title: "支付未完成", icon: "none" });
      await loadRegistrations({ silent: true });
      return;
    }
    try {
      const synced = await syncAfterPaymentSheet(result.id);
      if (
        isRegistrationPaymentConfirmed({
          status: synced.status,
          paymentStatus: synced.paymentStatus,
        })
      ) {
        uni.showToast({ title: "支付成功", icon: "success" });
        await loadRegistrations({ silent: true });
        return;
      }
    } catch {
      /* 同步失败时仍可能已支付，刷新列表保留待支付态 */
    }
    uni.showToast({
      title: REGISTRATION_PAYMENT_PENDING_CONFIRM_TOAST,
      icon: "none",
    });
    await loadRegistrations({ silent: true });
  } catch (e) {
    uni.showToast({ title: errMessage(e), icon: "none" });
  } finally {
    payingId.value = "";
  }
}

async function onCancel(item: Registration) {
  const res = await uni.showModal({
    title: "取消报名",
    content: "确定取消该活动报名？",
  });
  if (!res.confirm) return;
  try {
    await cancelRegistration(item.id);
    uni.showToast({ title: "已取消", icon: "none" });
    await loadRegistrations({ silent: true });
  } catch (e) {
    uni.showToast({ title: errMessage(e), icon: "none" });
  }
}

function formatYuan(cents: number): string {
  return (cents / 100).toFixed(2);
}

function clearWalletDisplay() {
  pendingDisplay.value = "--";
  availableDisplay.value = "--";
}

/** silent：已有金额时不先清空成 --，避免返回闪屏 */
async function loadWallet(opts: { silent?: boolean } = {}) {
  walletGen += 1;
  const gen = walletGen;
  if (!opts.silent) clearWalletDisplay();
  try {
    const wallet = await getWallet();
    if (gen !== walletGen || !user.isLoggedIn) return;
    pendingDisplay.value = formatYuan(wallet.pendingCents);
    availableDisplay.value = formatYuan(wallet.availableCents);
  } catch {
    if (gen !== walletGen) return;
    if (!opts.silent) clearWalletDisplay();
    markMinePageDirty();
  }
}

async function onLogin() {
  if (busy.value) return;
  busy.value = true;
  try {
    await user.login();
    if (!user.guideProfileIfNeeded("login")) {
      uni.showToast({ title: "登录成功", icon: "none" });
    }
    await Promise.all([
      loadRegistrations({ silent: items.value.length > 0 }),
      loadWallet({ silent: walletHasValue() }),
    ]);
  } catch (e) {
    uni.showToast({
      title: e instanceof Error ? e.message : "登录失败",
      icon: "none",
    });
  } finally {
    busy.value = false;
  }
}

function onProfileTap() {
  if (!user.isLoggedIn) void onLogin();
}

function goOrganizerMine() {
  uni.navigateTo({ url: "/pages/organizer/list" });
}

function goProfile() {
  uni.navigateTo({ url: "/pages/mine/profile" });
}

function goWallet(tab: "ledger" | "pending") {
  uni.navigateTo({
    url: `/pages/mine/wallet?tab=${encodeURIComponent(tab)}`,
  });
}

function goCommunityMine() {
  uni.navigateTo({ url: "/pages/community/mine" });
}

function goHome() {
  uni.switchTab({ url: "/pages/home/index" });
}

function goDetail(item: Registration) {
  const activityId = item.activity?.id || item.activityId;
  if (!activityId) {
    uni.showToast({ title: "活动不存在", icon: "none" });
    return;
  }
  uni.navigateTo({
    url: `/pages/activity/detail?id=${encodeURIComponent(activityId)}`,
  });
}

onShow(() => {
  if (!user.isLoggedIn) {
    walletGen += 1;
    clearWalletDisplay();
    items.value = [];
    loading.value = false;
    pageHydrated = false;
    return;
  }
  void user.refreshIdentity().catch(() => {
    /* 网络失败时保留本地态 */
  });
  // 仅首次 / 报名成功等改过数据时重拉；纯浏览二级页返回不刷新
  const shouldLoad = consumeMinePageDirty() || !pageHydrated;
  if (!shouldLoad) return;
  void loadRegistrations({ silent: items.value.length > 0 });
  void loadWallet({ silent: walletHasValue() });
});
</script>

<style scoped lang="scss">
.section-title {
  font-size: 28rpx;
  font-weight: 700;
  color: $ed-color-text;
  margin-bottom: 12rpx;
}

.section-title.block {
  display: block;
  margin: 8rpx 0 16rpx;
}

.profile {
  display: flex;
  flex-direction: column;
  margin-bottom: 20rpx;
}

.profile-head {
  display: flex;
  align-items: center;
  gap: 24rpx;
}

.wallet {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  margin-top: 28rpx;
  padding-top: 24rpx;
  border-top: 1rpx solid $ed-color-border;
}

.wallet-main {
  flex: 1;
  min-width: 0;
}

.wallet-label {
  display: block;
  font-size: 22rpx;
  color: $ed-color-text-secondary;
}

.wallet-amount {
  display: flex;
  align-items: baseline;
  margin-top: 8rpx;
  color: $ed-color-text;
}

.wallet-currency {
  margin-right: 4rpx;
  font-size: 28rpx;
  font-weight: 700;
}

.wallet-figure {
  font-size: 56rpx;
  font-weight: 700;
  line-height: 1;
}

.wallet-side {
  text-align: right;
}

.wallet-pending {
  display: block;
  margin-top: 10rpx;
  font-size: 32rpx;
  font-weight: 700;
  color: $ed-color-brand;
}

.avatar {
  width: 112rpx;
  height: 112rpx;
  border-radius: 50%;
  flex-shrink: 0;
  background: $ed-color-brand-soft;
  border: 1rpx solid $ed-color-border;
  box-sizing: border-box;
}

.avatar-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  overflow: hidden;
}

.avatar-head {
  width: 36rpx;
  height: 36rpx;
  border-radius: 50%;
  background: $ed-color-brand;
  margin-bottom: 8rpx;
}

.avatar-body {
  width: 64rpx;
  height: 28rpx;
  border-radius: 32rpx 32rpx 0 0;
  background: $ed-color-brand;
}

.profile-meta {
  flex: 1;
  min-width: 0;
}

.nickname {
  display: block;
  font-size: 34rpx;
  font-weight: 700;
  color: $ed-color-text;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-sub {
  display: block;
  margin-top: 8rpx;
  font-size: 24rpx;
  color: $ed-color-text-secondary;
}

.msg {
  display: block;
  font-size: 24rpx;
  color: $ed-color-terracotta;
  margin-top: 8rpx;
}

.entry-row {
  display: flex;
  gap: 16rpx;
  margin: 0 0 24rpx;
}

.entry {
  flex: 1;
  height: 80rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12rpx;
  border-radius: $ed-radius-input;
  font-size: 26rpx;
  font-weight: 600;
}

$ed-color-accent: #e56f3e !default;

.entry-primary {
  background: $ed-color-accent;
  color: #ffffff;
  box-shadow: 0 8rpx 20rpx rgba(229, 111, 62, 0.3);
}

.entry-tertiary {
  background: $ed-color-navy;
  color: #ffffff;
  box-shadow: 0 8rpx 20rpx rgba(58, 90, 120, 0.28);
}

.entry-secondary {
  background: $ed-color-brand;
  color: #ffffff;
  box-shadow: 0 8rpx 20rpx rgba(30, 155, 136, 0.28);
}

.ico {
  position: relative;
  flex-shrink: 0;
  box-sizing: border-box;
}

.ico-list,
.ico-post,
.ico-person {
  width: 32rpx;
  height: 32rpx;
  background-color: currentColor;
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-position: center;
  -webkit-mask-size: contain;
  mask-repeat: no-repeat;
  mask-position: center;
  mask-size: contain;
}

.ico-list {
  -webkit-mask-image: url("/static/ico/person-list.png");
  mask-image: url("/static/ico/person-list.png");
}

.ico-post {
  -webkit-mask-image: url("/static/ico/doc.svg");
  mask-image: url("/static/ico/doc.svg");
}

.ico-person {
  -webkit-mask-image: url("/static/ico/person.svg");
  mask-image: url("/static/ico/person.svg");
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
  padding-top: 80rpx;
}

.empty-title {
  font-size: 32rpx;
  color: $ed-color-text;
  font-weight: 700;
  margin-bottom: 12rpx;
}

.empty-desc {
  font-size: 26rpx;
  color: $ed-color-text-muted;
  margin-bottom: 40rpx;
}

.empty .ed-btn {
  width: auto;
  margin: 0;
}

.list {
  display: flex;
  flex-direction: column;
}

.card {
  background: $ed-color-surface;
  border-radius: $ed-radius-card;
  border: 1rpx solid $ed-color-border;
}

.profile.card {
  padding: $ed-space-card;
}

.status {
  flex-shrink: 0;
}

.pay-btn {
  width: 100%;
  margin: 0;
  padding: 0 16rpx;
  font-size: 24rpx;
  font-weight: 600;
}

.pay-btn::after {
  border: none;
}

.alc-action-link {
  display: block;
  width: 100%;
  padding: 8rpx 0;
  text-align: center;
  line-height: 1.3;
  font-weight: 600;
}
</style>
