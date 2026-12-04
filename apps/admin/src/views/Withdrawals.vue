<script setup lang="ts">
import {
  WITHDRAWAL_STATUS_LABEL,
  WithdrawalStatusCode,
  type WithdrawalStatusValue,
} from "@activity/shared";
import { Refresh } from "@element-plus/icons-vue";
import { reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { listWithdrawals, type AdminWithdrawalRow } from "../api/admin";
import PageHeader from "../components/PageHeader.vue";
import ProTableLite from "../components/ProTableLite.vue";
import SearchForm from "../components/SearchForm.vue";
import StatusPill from "../components/StatusPill.vue";
import UserIdentity from "../components/UserIdentity.vue";
import { useTable } from "../composables/useTable";
import { handleListError } from "../utils/errors";
import { displayName, formatDateTime } from "../utils/format";

type Tone = "ok" | "warn" | "danger" | "info" | "neutral";

const STATUS_TONE: Record<WithdrawalStatusValue, Tone> = {
  [WithdrawalStatusCode.Creating]: "neutral",
  [WithdrawalStatusCode.Transferring]: "info",
  [WithdrawalStatusCode.Succeeded]: "ok",
  [WithdrawalStatusCode.Failed]: "danger",
};

const router = useRouter();

/** 表单态：用户正在编辑的筛选条件 */
const form = reactive({ status: "" });

/** 已应用态：点「查询」后才参与请求 */
const applied = ref<{ status?: string }>({});

const { rows, loading, load, refresh } = useTable<AdminWithdrawalRow>({
  // 无分页接口：useTable 支持直接返回数组
  fetch: async () => (await listWithdrawals({ ...applied.value })).items,
  onError: (error) => handleListError(error, router, "加载失败"),
});

function search(): void {
  applied.value = { status: form.status || undefined };
  void load(1);
}

function reset(): void {
  form.status = "";
  search();
}

function yuan(cents: number): string {
  return `¥${(cents / 100).toFixed(2)}`;
}
</script>

<template>
  <div>
    <PageHeader
      title="提现记录"
      description="发布者提现单的只读观察，最近 100 条；不提供审核、重试或手动退款（ADR-0020）。"
    >
      <template #actions>
        <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
      </template>
    </PageHeader>

    <ProTableLite :data="rows" :loading="loading" row-key="id" empty-text="暂无提现记录">
      <template #toolbar>
        <SearchForm :loading="loading" @search="search" @reset="reset">
          <el-select v-model="form.status" clearable placeholder="状态" class="filters__select">
            <el-option
              v-for="(label, value) in WITHDRAWAL_STATUS_LABEL"
              :key="value"
              :label="label"
              :value="value"
            />
          </el-select>
        </SearchForm>
      </template>

      <el-table-column label="提现单号" min-width="220">
        <template #default="{ row }">
          <div class="cell-stack">
            <span class="mono">{{ row.outBillNo }}</span>
            <span v-if="row.transferBillNo" class="mono text-muted">
              微信 {{ row.transferBillNo }}
            </span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="用户" min-width="220">
        <template #default="{ row }">
          <UserIdentity :name="displayName(row.nickname)" :sub="row.userId" :size="28" />
        </template>
      </el-table-column>
      <el-table-column label="金额" width="110">
        <template #default="{ row }">
          <span class="cell-title">{{ yuan(row.amountCents) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="手续费" width="110">
        <template #default="{ row }">
          <span class="text-secondary">{{ yuan(row.feeCents) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="到账金额" width="120">
        <template #default="{ row }">
          <span class="text-secondary">{{ yuan(row.payoutCents) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" min-width="150">
        <template #default="{ row }">
          <div class="cell-stack">
            <StatusPill
              :tone="STATUS_TONE[row.status as WithdrawalStatusValue] ?? 'neutral'"
              :label="WITHDRAWAL_STATUS_LABEL[row.status as WithdrawalStatusValue] ?? row.status"
            />
            <span v-if="row.wechatState" class="mono text-muted">{{ row.wechatState }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="失败原因" min-width="200">
        <template #default="{ row }">
          <el-tooltip
            v-if="row.failReason"
            :content="row.failReason"
            placement="top"
            :show-after="200"
          >
            <span class="cell-ellipsis text-secondary">{{ row.failReason }}</span>
          </el-tooltip>
          <span v-else class="text-muted">—</span>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="160">
        <template #default="{ row }">
          <span class="text-secondary">{{ formatDateTime(row.createdAt) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="完成时间" width="160">
        <template #default="{ row }">
          <span class="text-secondary">{{ formatDateTime(row.finishedAt) }}</span>
        </template>
      </el-table-column>
    </ProTableLite>
  </div>
</template>

<style scoped>
.filters__select {
  width: 160px;
}

.cell-stack {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cell-title {
  font-weight: 500;
  color: var(--text-primary);
}

.cell-ellipsis {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

@media (max-width: 900px) {
  .filters__select {
    width: 100%;
  }
}
</style>
