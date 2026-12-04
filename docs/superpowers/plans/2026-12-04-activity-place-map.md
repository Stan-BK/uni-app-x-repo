# 活动地点打开地图 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 活动详情页的地点文字可点击：有坐标时打开小程序地图，无坐标或打开失败时复制地址并提示。

**Architecture:** 新增 `apps/mp/src/adapters/map.ts`，收口 `uni.openLocation` 与复制降级；详情页只调用 `openActivityPlace`，并根据 `hasValidPlaceCoords` 选择提示文案。后端与接口不变，坐标字段已由 `GET /public/activities/:id` 返回。

**Tech Stack:** uni-app Vue3 + TypeScript（`vue-tsc`）、`uni.openLocation`、`uni.setClipboardData`、Node 22 类型剥离（仅用于临时自检脚本）。

**Spec:** [docs/superpowers/specs/2026-12-04-activity-place-map-design.md](../specs/2026-12-04-activity-place-map-design.md)

## Global Constraints

- 只改 `apps/mp`，不改 `apps/api`、`packages/shared`、数据库和接口契约。
- `apps/mp` 没有测试框架，本计划不引入。纯函数用临时脚本自检，自检文件用完即删。
- 平台差异收口在 `adapters/`，页面不写 H5 或小程序分支。
- 页面文案使用中文；代码注释与仓库现有风格一致。
- 不向用户展示经纬度，不写日志，不新增埋点。
- 工作分支为 `feat/activity-place-map`，不在 `main` 上直接改动。

---

### Task 0: 基线检查

**Files:** 无改动。

- [ ] **Step 1: 记录类型检查基线**

Run: `cd /Users/kkk/Repositories/uni-app-x-repo && pnpm --filter @activity/mp type-check`
Expected: 退出码 0。若基线已有错误，记录错误数量与文件，后续只保证不新增错误。

- [ ] **Step 2: 确认分支**

Run: `git branch --show-current`
Expected: `feat/activity-place-map`

---

### Task 1: 地图适配层

**Files:**
- Create: `apps/mp/src/adapters/map.ts`
- Temp (删除): `tmp-map-check.mts`（仓库根目录，仅用于自检，Step 4 删除）

- [ ] **Step 1: 先写自检脚本（此时模块不存在，应失败）**

在仓库根目录创建 `tmp-map-check.mts`：

```ts
import assert from "node:assert/strict";
import { hasValidPlaceCoords } from "./apps/mp/src/adapters/map.ts";

assert.equal(hasValidPlaceCoords({ name: "a", lat: 30.25, lng: 120.17 }), true);
assert.equal(hasValidPlaceCoords({ name: "a", lat: null, lng: 120.17 }), false);
assert.equal(hasValidPlaceCoords({ name: "a", lat: 30.25 }), false);
assert.equal(hasValidPlaceCoords({ name: "a", lat: NaN, lng: 120.17 }), false);
assert.equal(hasValidPlaceCoords({ name: "a", lat: 91, lng: 120 }), false);
assert.equal(hasValidPlaceCoords({ name: "a", lat: 30, lng: 181 }), false);
assert.equal(hasValidPlaceCoords({ name: "a", lat: 0, lng: 0 }), true);
console.log("map coords check passed");
```

- [ ] **Step 2: 运行自检，确认失败**

Run: `node tmp-map-check.mts`
Expected: FAIL，错误包含 `Cannot find module` 或 `ERR_MODULE_NOT_FOUND`（`adapters/map.ts` 尚未创建）。

- [ ] **Step 3: 实现适配层**

创建 `apps/mp/src/adapters/map.ts`：

```ts
/** 地图适配：打开活动地点；无坐标、不支持或失败时降级复制地址。平台差异收口在此。 */

export type ActivityPlace = {
  name: string;
  lat?: number | null;
  lng?: number | null;
};

/** 打开地图的结果；`copied` 表示已降级为复制地址 */
export type PlaceOpenOutcome = "opened" | "copied" | "failed";

/** 坐标是否可用于地图：两者均为有限数字，且在经纬度范围内 */
export function hasValidPlaceCoords(p: ActivityPlace): boolean {
  const { lat, lng } = p;
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function tryOpenLocation(p: ActivityPlace & { lat: number; lng: number }): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      uni.openLocation({
        latitude: p.lat,
        longitude: p.lng,
        name: p.name,
        address: p.name,
        scale: 16,
        success: () => resolve(true),
        fail: () => resolve(false),
      });
    } catch {
      // 平台不支持 openLocation 时同步抛错，按失败处理
      resolve(false);
    }
  });
}

function copyPlaceName(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    uni.setClipboardData({
      data: name,
      success: () => resolve(true),
      fail: () => resolve(false),
    });
  });
}

/**
 * 打开活动地点。
 * 1. 坐标有效时调用 `uni.openLocation`，成功返回 `opened`。
 * 2. 无坐标或打开失败时复制地点名称，返回 `copied`。
 * 3. 复制也失败时返回 `failed`。
 */
export async function openActivityPlace(p: ActivityPlace): Promise<PlaceOpenOutcome> {
  const name = p.name.trim();
  if (hasValidPlaceCoords(p)) {
    const opened = await tryOpenLocation({
      name,
      lat: p.lat as number,
      lng: p.lng as number,
    });
    if (opened) return "opened";
  }
  const copied = await copyPlaceName(name);
  return copied ? "copied" : "failed";
}
```

- [ ] **Step 4: 运行自检，确认通过，并删除临时文件**

Run: `node tmp-map-check.mts`
Expected: 输出 `map coords check passed`

Run: `rm tmp-map-check.mts`
Expected: 仓库根目录不再有该文件。

- [ ] **Step 5: 类型检查**

Run: `pnpm --filter @activity/mp type-check`
Expected: 与 Task 0 基线相同（不新增错误）。

- [ ] **Step 6: 提交**

Run:
```bash
git add apps/mp/src/adapters/map.ts
git commit -m "feat(mp): 活动地点地图适配层

为什么：详情页要打开地图，但 H5 与小程序能力不同，平台差异放在适配层，业务页只调一个函数。无坐标或打开失败时复制地址，避免死路。"
```

---

### Task 2: 活动详情页接入

**Files:**
- Modify: `apps/mp/src/pages/activity/detail.vue`（模板地点行、脚本 import 与方法、样式）

- [ ] **Step 1: 地点行改为可点击**

把模板中的地点行（约 33-37 行）：

```vue
        <view class="meta-row">
          <view class="ed-ico ed-ico-pin" />
          <text class="meta-label">地点</text>
          <text class="meta-value">{{ activity.place || "—" }}</text>
        </view>
```

替换为：

```vue
        <view class="meta-row">
          <view class="ed-ico ed-ico-pin" />
          <text class="meta-label">地点</text>
          <text
            class="meta-value"
            :class="{ 'place-link': hasPlace }"
            @click="onOpenPlace"
          >{{ activity.place || "—" }}</text>
        </view>
```

- [ ] **Step 2: 增加 import**

在脚本中，把：

```ts
import { useUserStore } from "@/stores/user";
```

替换为：

```ts
import { hasValidPlaceCoords, openActivityPlace } from "@/adapters/map";
import { useUserStore } from "@/stores/user";
```

- [ ] **Step 3: 增加 `hasPlace` 与 `onOpenPlace`**

在 `async function onShare() {` 之前插入：

```ts
const hasPlace = computed(() => !!activity.value?.place?.trim());

async function onOpenPlace() {
  const a = activity.value;
  if (!a || !hasPlace.value) return;
  const place = {
    name: a.place.trim(),
    lat: a.placeLat,
    lng: a.placeLng,
  };
  const outcome = await openActivityPlace(place);
  if (outcome === "opened") return;
  if (outcome === "failed") {
    uni.showToast({ title: "打开地图失败", icon: "none" });
    return;
  }
  uni.showToast({
    title: hasValidPlaceCoords(place)
      ? "地图打开失败，已复制地址"
      : "暂无地图坐标，已复制地址",
    icon: "none",
  });
}

```

- [ ] **Step 4: 增加可点击样式**

在样式中，把 `.section-head {` 这一段之前插入（紧跟在 `.meta-value` 规则之后）：

```scss
.place-link {
  color: $ed-color-brand;
  text-decoration: underline;
}

```

- [ ] **Step 5: 类型检查**

Run: `pnpm --filter @activity/mp type-check`
Expected: 与 Task 0 基线相同（不新增错误）。

- [ ] **Step 6: 提交**

Run:
```bash
git add apps/mp/src/pages/activity/detail.vue
git commit -m "feat(mp): 活动详情页地点可打开地图

为什么：地点只有文字，用户无法直接看到位置。有坐标时打开地图，无坐标时复制地址，符合已确认的 spec。"
```

---

### Task 3: 构建与人工验收

**Files:** 无改动。

- [ ] **Step 1: 构建小程序**

Run: `pnpm --filter @activity/mp build:mp-weixin`
Expected: 构建成功，无新增错误。

- [ ] **Step 2: 人工验收（微信开发者工具）**

以下项目需人工执行，代码侧无法自动验证：
- 有坐标的活动：点击地点，地图打开，显示活动名称与地址。
- 无坐标的历史活动：点击地点，剪贴板内容为地点名称，toast 为「暂无地图坐标，已复制地址」。
- 地点为空：文字为「—」，点击无反应。
- 拒绝位置权限的场景：确认 `openLocation` 是否仍能打开；若失败，应降级复制。

- [ ] **Step 3: H5 实测（可选，但需记录结论）**

在 H5 端打开详情页，点击地点。记录 `openLocation` 是否可用：
- 可用：记录结论。
- 不可用或无回调：降级复制应生效。若 H5 既无成功也无失败回调，页面不会弹出 toast，需在 spec 中补充说明。

---

### Task 4: 文档同步

**Files:**
- Modify: `docs/roadmap.md`（P1-7 条目）
- Modify: `docs/superpowers/specs/2026-12-04-activity-place-map-design.md`（状态与文档同步清单）

- [ ] **Step 1: 勾选 roadmap 代码项**

把 `docs/roadmap.md` 中 P1-7 的两项改为已完成，并注明人工手测待执行：

```markdown
- [x] `adapters/map.ts`：有坐标时 `uni.openLocation`，无坐标或失败时降级复制地址
- [x] 活动详情页地点可点击，无地点时不可点击（微信开发者工具与 H5 手测待人工执行）
```

- [ ] **Step 2: 更新 spec 状态**

把 spec 的状态改为 `Implemented（待人工手测）`，并把第 9 节文档同步清单中的两项勾选。

- [ ] **Step 3: 提交**

Run:
```bash
git add docs/roadmap.md docs/superpowers/specs/2026-12-04-activity-place-map-design.md docs/superpowers/plans/2026-12-04-activity-place-map.md
git commit -m "docs: 活动地点地图的设计、计划与 roadmap

为什么：本功能是用户可见的行为变化，按项目规则需在 roadmap 留痕，并保留设计与计划以便追溯。"
```

---

## Self-Review

- **Spec 覆盖：** 目标与成功标准 → Task 1、Task 2；适配层接口 → Task 1 Step 3；详情页行为与提示文案 → Task 2 Step 1、Step 3；样式 → Task 2 Step 4；错误处理 → Task 1 Step 3 的 `try/catch` 与降级；验证 → Task 0、Task 3；文档同步 → Task 4。
- **占位符检查：** 无 TBD 或「适当处理」类描述。人工验收项已列明具体预期。
- **类型一致性：** `ActivityPlace`、`PlaceOpenOutcome`、`hasValidPlaceCoords`、`openActivityPlace` 在 Task 1 定义，Task 2 中的导入与调用保持一致。
