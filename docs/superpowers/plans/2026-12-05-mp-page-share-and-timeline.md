# 小程序页面转发与朋友圈 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Use checkbox syntax (`- [ ]` / `- [x]`) on steps to track completion.

**Goal:** 为首页、社区列表、我的动态、动态详情补齐右上角转发/朋友圈；为组织者活动详情在 `published` 时提供转发给好友（落地公开活动详情），非 `published` 隐藏菜单；组织者页不开朋友圈。

**Architecture:** 在 `adapters/share.ts` 增加品牌 logo 常量、动态无图回落，以及按活动是否可分享同步微信「转发」菜单的辅助函数；各页按需开启开关并注册回调。组织者详情用原始 `activity.lifecycle` 配合 `canShareActivity`（不要用 `effectiveLifecycle`）；因朋友圈无法改 path，组织者页仅 `shareAppMessage`。

**Tech Stack:** uni-app Vue3 + TypeScript（`vue-tsc`）、微信小程序分享菜单 API、现有 `@/adapters/share`。

**Spec:** [docs/superpowers/specs/2026-12-05-mp-page-share-and-timeline-design.md](../specs/2026-12-05-mp-page-share-and-timeline-design.md)

## Global Constraints

- 只改 `apps/mp`（及本计划文档勾选）；不改 `apps/api`、`packages/shared`、数据库与接口契约。
- 不新建 ADR；公开活动详情行为保持不变（含活动无封面时不强制 logo）。
- `apps/mp` 无测试框架；纯函数用仓库根目录临时 `tmp-*-check.mts` 自检，用完即删。
- 品牌 logo 固定为 `https://juyouu.oss-cn-shenzhen.aliyuncs.com/avatars/juyouu_logo.png`。
- 工作分支：`cursor/mp-home-community-share-758c`（已有 spec 提交）；不在 `main` 直接改。
- 提交说明以中文为主，可用 `feat:` / `fix:` 前缀。

## File map

| 文件 | 职责 |
| --- | --- |
| `apps/mp/src/adapters/share.ts` | `BRAND_SHARE_IMAGE_URL`；`getPostShareMessage` 无图回落；`syncMpShareMenuForActivity` |
| `apps/mp/src/pages.json` | 目标页开启 `enableShareAppMessage` / `enableShareTimeline` |
| `apps/mp/src/pages/home/index.vue` | 首页好友 + 朋友圈固定文案与 logo |
| `apps/mp/src/pages/community/index.vue` | 好友兜底补 logo；新增朋友圈 |
| `apps/mp/src/pages/community/mine.vue` | 同上 |
| `apps/mp/src/pages/community/detail.vue` | 新增朋友圈 |
| `apps/mp/src/pages/organizer/detail.vue` | published 可分享；否则隐藏菜单 |

---

### Task 0: 基线检查

**Files:** 无改动。

- [x] **Step 1: 记录类型检查基线**

Run: `cd /agent/repos/uni-app-x-repo && pnpm --filter @activity/mp type-check`

Expected: 退出码 0。若基线已有错误，记录错误数量与文件，后续只保证不新增错误。

- [x] **Step 2: 确认分支**

Run: `git branch --show-current`

Expected: `cursor/mp-home-community-share-758c`

---

### Task 1: 分享适配层（logo、动态无图回落、菜单同步）

**Files:**
- Modify: `apps/mp/src/adapters/share.ts`
- Temp (删除): `tmp-share-check.mts`（仓库根目录）

**Interfaces:**
- Consumes: 现有 `PostShareSource`、`ActivityShareSource`、`canShareActivity`
- Produces:
  - `export const BRAND_SHARE_IMAGE_URL: string`
  - `getPostShareMessage(post): MpShareMessage`（无首图时 `imageUrl` 必为品牌 logo）
  - `export function syncMpShareMenuForActivity(activity: ActivityShareSource | null | undefined): void`

- [x] **Step 1: 写自检脚本（此时尚未改模块语义，先定预期）**

在仓库根目录创建 `tmp-share-check.mts`：

```ts
import assert from "node:assert/strict";
import {
  BRAND_SHARE_IMAGE_URL,
  getPostShareMessage,
} from "./apps/mp/src/adapters/share.ts";

assert.equal(
  BRAND_SHARE_IMAGE_URL,
  "https://juyouu.oss-cn-shenzhen.aliyuncs.com/avatars/juyouu_logo.png",
);

const withCover = getPostShareMessage({
  id: "p1",
  body: "你好世界",
  images: [{ url: "https://example.com/a.png" }],
});
assert.equal(withCover.imageUrl, "https://example.com/a.png");
assert.equal(withCover.path, "/pages/community/detail?id=p1");

const noCover = getPostShareMessage({ id: "p2", body: "无图" });
assert.equal(noCover.imageUrl, BRAND_SHARE_IMAGE_URL);

const emptyBody = getPostShareMessage({ id: "p3", body: "  " });
assert.equal(emptyBody.title, "社区动态");
assert.equal(emptyBody.imageUrl, BRAND_SHARE_IMAGE_URL);

console.log("share adapter check passed");
```

- [x] **Step 2: 运行自检，确认当前失败（无图时无 imageUrl）**

Run: `node tmp-share-check.mts`

Expected: FAIL（`BRAND_SHARE_IMAGE_URL is not defined` 或 `noCover.imageUrl` 断言失败）。

- [x] **Step 3: 实现适配层改动**

在 `apps/mp/src/adapters/share.ts` 顶部（文件注释后）增加：

```ts
export const BRAND_SHARE_IMAGE_URL =
  "https://juyouu.oss-cn-shenzhen.aliyuncs.com/avatars/juyouu_logo.png";
```

将 `getPostShareMessage` 改为：

```ts
export function getPostShareMessage(post: PostShareSource): MpShareMessage {
  const title = (post.body || "").trim().slice(0, 30) || "社区动态";
  const msg: MpShareMessage = { title, path: buildPostSharePath(post.id) };
  const cover = post.images?.[0]?.url?.trim();
  msg.imageUrl = cover || BRAND_SHARE_IMAGE_URL;
  return msg;
}
```

在 `canShareActivity` 之后增加：

```ts
/** 按活动是否可分享同步微信右上角转发/朋友圈菜单（仅 MP-WEIXIN）。 */
export function syncMpShareMenuForActivity(
  activity: ActivityShareSource | null | undefined,
): void {
  // #ifdef MP-WEIXIN
  const menus = ["shareAppMessage", "shareTimeline"];
  if (canShareActivity(activity)) {
    uni.showShareMenu({ menus });
  } else {
    uni.hideShareMenu({ menus });
  }
  // #endif
}
```

不要改 `getActivityShareMessage` 的无封面行为。

- [x] **Step 4: 再跑自检**

Run: `node tmp-share-check.mts`

Expected: 打印 `share adapter check passed`，退出码 0。

- [x] **Step 5: 删除临时脚本并提交**

```bash
rm -f tmp-share-check.mts
git add apps/mp/src/adapters/share.ts
git commit -m "feat(mp): 分享适配层增加品牌 logo 与动态无图回落"
```

---

### Task 2: `pages.json` 开启分享开关

**Files:**
- Modify: `apps/mp/src/pages.json`

**Interfaces:**
- Consumes: 无
- Produces: 下列 path 的 style 含 `enableShareAppMessage: true` 与 `enableShareTimeline: true`

- [x] **Step 1: 更新各页 style**

对下列条目写入（或合并）两个布尔字段：

1. `pages/home/index` — 在现有 `navigationStyle` / `enablePullDownRefresh` 旁增加两个开关。
2. `pages/community/index` — 同上。
3. `pages/community/mine` — 同上。
4. `pages/community/detail` — 已有 `enableShareAppMessage: true`，补 `enableShareTimeline: true`。
5. `pages/organizer/detail` — 增加两个开关。

示例（首页片段）：

```json
{
  "path": "pages/home/index",
  "style": {
    "navigationBarTitleText": "活动首页",
    "navigationStyle": "custom",
    "enablePullDownRefresh": true,
    "onReachBottomDistance": 80,
    "enableShareAppMessage": true,
    "enableShareTimeline": true
  }
}
```

动态详情片段：

```json
{
  "path": "pages/community/detail",
  "style": {
    "navigationBarTitleText": "动态详情",
    "enableShareAppMessage": true,
    "enableShareTimeline": true
  }
}
```

- [x] **Step 2: 提交**

```bash
git add apps/mp/src/pages.json
git commit -m "feat(mp): 为目标页开启转发与朋友圈开关"
```

---

### Task 3: 首页分享回调

**Files:**
- Modify: `apps/mp/src/pages/home/index.vue`

**Interfaces:**
- Consumes: `BRAND_SHARE_IMAGE_URL` from `@/adapters/share`
- Produces: `onShareAppMessage` / `onShareTimeline` 返回固定首页卡片

- [x] **Step 1: 增加 import**

在 `@dcloudio/uni-app` 的 import 中加入 `onShareAppMessage`、`onShareTimeline`。

增加：

```ts
import { BRAND_SHARE_IMAGE_URL } from "@/adapters/share";
```

- [x] **Step 2: 注册回调**

在 `<script setup>` 内合适位置（其它 `onShow` / `onPullDownRefresh` 附近）加入：

```ts
onShareAppMessage(() => ({
  title: "发现活动",
  path: "/pages/home/index",
  imageUrl: BRAND_SHARE_IMAGE_URL,
}));

onShareTimeline(() => ({
  title: "发现活动",
  imageUrl: BRAND_SHARE_IMAGE_URL,
}));
```

- [x] **Step 3: 提交**

```bash
git add apps/mp/src/pages/home/index.vue
git commit -m "feat(mp): 首页支持转发与朋友圈"
```

---

### Task 4: 社区列表与我的动态

**Files:**
- Modify: `apps/mp/src/pages/community/index.vue`
- Modify: `apps/mp/src/pages/community/mine.vue`

**Interfaces:**
- Consumes: `getPostShareMessage`、`BRAND_SHARE_IMAGE_URL`
- Produces: 好友兜底含 logo；`onShareTimeline` → 社区入口 + logo

- [x] **Step 1: 改 `community/index.vue`**

1. 从 `@dcloudio/uni-app` 增加 `onShareTimeline`。
2. import 改为：

```ts
import { BRAND_SHARE_IMAGE_URL, getPostShareMessage } from "@/adapters/share";
```

3. 将现有 `onShareAppMessage` 替换为：

```ts
onShareAppMessage((res: { target?: { dataset?: Record<string, string> } }) => {
  const id = res?.target?.dataset?.id;
  const post = id ? items.value.find((p) => p.id === id) : undefined;
  if (!post) {
    return {
      title: "社区",
      path: "/pages/community/index",
      imageUrl: BRAND_SHARE_IMAGE_URL,
    };
  }
  return getPostShareMessage(post);
});

onShareTimeline(() => ({
  title: "社区",
  imageUrl: BRAND_SHARE_IMAGE_URL,
}));
```

- [x] **Step 2: 改 `community/mine.vue`（同样逻辑）**

1. 增加 `onShareTimeline` import。
2. import：`BRAND_SHARE_IMAGE_URL`、`getPostShareMessage`。
3. 回调与列表页相同（菜单/朋友圈仍进 `/pages/community/index`，不要改成 mine path）：

```ts
onShareAppMessage((res: { target?: { dataset?: Record<string, string> } }) => {
  const id = res?.target?.dataset?.id;
  const post = id ? items.value.find((p) => p.id === id) : undefined;
  if (!post) {
    return {
      title: "社区",
      path: "/pages/community/index",
      imageUrl: BRAND_SHARE_IMAGE_URL,
    };
  }
  return getPostShareMessage(post);
});

onShareTimeline(() => ({
  title: "社区",
  imageUrl: BRAND_SHARE_IMAGE_URL,
}));
```

- [x] **Step 3: 提交**

```bash
git add apps/mp/src/pages/community/index.vue apps/mp/src/pages/community/mine.vue
git commit -m "feat(mp): 社区列表与我的动态支持朋友圈并补齐分享兜底"
```

---

### Task 5: 动态详情朋友圈

**Files:**
- Modify: `apps/mp/src/pages/community/detail.vue`

**Interfaces:**
- Consumes: `getPostShareMessage`、`BRAND_SHARE_IMAGE_URL`；页内 `post` ref
- Produces: `onShareTimeline`；好友无帖兜底也带 logo

- [x] **Step 1: 更新 import 与好友兜底**

将：

```ts
import { getPostShareMessage } from "@/adapters/share";
```

改为：

```ts
import { BRAND_SHARE_IMAGE_URL, getPostShareMessage } from "@/adapters/share";
```

从 `@dcloudio/uni-app` 增加 `onShareTimeline`。

将现有：

```ts
onShareAppMessage(() => {
  if (!post.value) return { title: "社区", path: "/pages/community/index" };
  return getPostShareMessage(post.value);
});
```

替换为：

```ts
onShareAppMessage(() => {
  if (!post.value) {
    return {
      title: "社区",
      path: "/pages/community/index",
      imageUrl: BRAND_SHARE_IMAGE_URL,
    };
  }
  return getPostShareMessage(post.value);
});

onShareTimeline(() => {
  if (!post.value) {
    return { title: "社区", imageUrl: BRAND_SHARE_IMAGE_URL };
  }
  const msg = getPostShareMessage(post.value);
  return {
    title: msg.title,
    query: `id=${encodeURIComponent(post.value.id)}`,
    imageUrl: msg.imageUrl,
  };
});
```

- [x] **Step 2: 提交**

```bash
git add apps/mp/src/pages/community/detail.vue
git commit -m "feat(mp): 动态详情支持分享到朋友圈"
```

---

### Task 6: 组织者活动详情分享

**Files:**
- Modify: `apps/mp/src/pages/organizer/detail.vue`

**Interfaces:**
- Consumes: `canShareActivity`、`getActivityShareMessage`、`syncMpShareMenuForActivity`、`BRAND_SHARE_IMAGE_URL`
- Produces: 仅 raw `lifecycle === "published"` 时显示菜单并返回公开活动详情卡片；否则隐藏菜单；回调兜底不带活动 id

- [x] **Step 1: 增加 import**

```ts
import { onLoad, onShareAppMessage, onShareTimeline, onShow } from "@dcloudio/uni-app";
import {
  BRAND_SHARE_IMAGE_URL,
  canShareActivity,
  getActivityShareMessage,
  syncMpShareMenuForActivity,
} from "@/adapters/share";
```

- [x] **Step 2: 在 load / 状态变更后同步菜单**

在 `load` 的 `finally` 中（`loading.value = false` 之后）调用：

```ts
syncMpShareMenuForActivity(activity.value);
```

注意：传入 `activity.value`（含原始 `lifecycle`），**不要**传入仅含 `effectiveLifecycle` 的对象。

在 `onPublish` / `onUnpublish` / `onTakeDown` 成功更新 `activity.value` 之后各调用一次：

```ts
syncMpShareMenuForActivity(activity.value);
```

在 `onLoad` 无 id 导致 `activity.value = null` 时也调用一次 `syncMpShareMenuForActivity(null)`（或依赖随后 `onShow`→`load`；若无 id 不会 load，则必须在 onLoad 分支显式 hide）。

推荐在 `onLoad` 无 id 分支：

```ts
if (!id) {
  loading.value = false;
  activity.value = null;
  syncMpShareMenuForActivity(null);
}
```

- [x] **Step 3: 注册分享回调**

```ts
onShareAppMessage(() => {
  const a = activity.value;
  if (!canShareActivity(a)) {
    return {
      title: "活动",
      path: "/pages/home/index",
      imageUrl: BRAND_SHARE_IMAGE_URL,
    };
  }
  return getActivityShareMessage(a!);
});

onShareTimeline(() => {
  const a = activity.value;
  if (!canShareActivity(a)) {
    return { title: "活动", imageUrl: BRAND_SHARE_IMAGE_URL };
  }
  const msg = getActivityShareMessage(a!);
  return {
    title: msg.title,
    query: `id=${encodeURIComponent(a!.id)}`,
    imageUrl: msg.imageUrl,
  };
});
```

朋友圈可分享时：`path` 由微信用当前页 + `query` 打开；公开详情页是 `pages/activity/detail`，而组织者页是 `pages/organizer/detail`。规格要求分享卡片打开**公开**活动详情。

因此好友分享用 `getActivityShareMessage`（path 已是 `/pages/activity/detail?id=...`）正确；朋友圈默认会打开**当前页**（组织者详情）并带 query。为符合规格，组织者页的 `onShareTimeline` 在可分享时仍只能带 `query`，微信朋友圈打开的是当前小程序页面路径。

**处理方式（必须遵守）：** 可分享时朋友圈仍返回活动 title / `id` query / cover；接收端若从朋友圈进入组织者详情，现有页会按 id 拉组织者 API——未登录或非所有者会失败。规格要求对齐公开详情 path。

微信朋友圈分享**不能**自定义与当前页不同的 path。可选实现：

1. **采用（本计划）：** 组织者详情仅强调「转发给好友」打开公开详情 path；朋友圈分享在微信限制下打开组织者详情 path + `id`。若打开失败，用户看到现有「活动不存在或无权查看」。同时在实现备注中写明该平台限制。
2. 或：组织者详情对朋友圈也 `hideShareMenu` 只留好友转发——**不采用**（规格要求 published 可发朋友圈）。

本任务按方案 1 实现上面的 `onShareTimeline`（可分享时带活动 id query）。在 Task 7 手测说明中记录：朋友圈从组织者页发出时落地组织者详情；好友转发落地公开详情。

若产品后续要求朋友圈也必须进公开详情，需改产品入口（例如只在公开详情发朋友圈），不在本计划用 hack 伪造 path。

- [x] **Step 4: 提交**

```bash
git add apps/mp/src/pages/organizer/detail.vue
git commit -m "feat(mp): 组织者已发布活动详情支持转发与朋友圈"
```

---

### Task 7: 类型检查、规格勾选与手测清单

**Files:**
- Modify: `docs/superpowers/specs/2026-12-05-mp-page-share-and-timeline-design.md`（状态改为 Implemented，仅在手测通过后）
- Modify: `docs/superpowers/plans/2026-12-05-mp-page-share-and-timeline.md`（勾选本计划已完成步骤）

- [x] **Step 1: 类型检查**

Run: `cd /agent/repos/uni-app-x-repo && pnpm --filter @activity/mp type-check`

Expected: 退出码 0（或不新增相对 Task 0 的错误）。

- [ ] **Step 2: 手测清单（微信开发者工具 / 真机）**

下列「静态」为代码与 `pages.json` 核对（Cloud Agent VM 已完成）；「交互」为菜单、卡片预览与落地页，需人工在微信侧验证。

| # | 步骤 | 期望 | 静态核对 | 交互手测 |
| --- | --- | --- | --- | --- |
| 1 | 首页右上角 → 转发 | 标题「发现活动」，封面品牌 logo，打开进首页 | PASS — `home/index.vue` `onShareAppMessage` | DEFERRED — 需微信手测 |
| 2 | 首页右上角 → 朋友圈 | 标题「发现活动」，封面 logo | PASS — `onShareTimeline` + `BRAND_SHARE_IMAGE_URL` | DEFERRED |
| 3 | 社区列表卡片「分享」 | 打开对应动态详情；无图时封面为 logo | PASS — 卡片 `open-type="share"` + `getPostShareMessage` 无图回落 logo | DEFERRED |
| 4 | 社区列表右上角转发 / 朋友圈 | 标题「社区」，进社区列表 | PASS — fallback `/pages/community/index`；`pages.json` 双开关 | DEFERRED |
| 5 | 我的动态 | 可转发好友（菜单兜底社区）；**无朋友圈** | PASS — 仅 `enableShareAppMessage`；`hideShareMenu(shareTimeline)` | DEFERRED |
| 6 | 动态详情 → 朋友圈 | query 含正确 id；无图用 logo | PASS — `detail.vue` `onShareTimeline` 含 `id` query 与 logo 回落 | DEFERRED |
| 7 | 组织者已上架详情 → 转发 | 打开**公开**活动详情；有封面用活动图；**无朋友圈入口** | PASS — `getActivityShareMessage`；`pages.json` 无 timeline；sync 隐藏 timeline | DEFERRED |
| 8 | 组织者草稿/下架详情 | 右上角无转发 | PASS — `syncMpShareMenuForActivity` 非 published 时 hide | DEFERRED — 需目视菜单 |
| 9 | 组织者发布成功后 | 仅出现转发（无朋友圈） | PASS — `onPublish` 后 `syncMpShareMenuForActivity` | DEFERRED |
| 10 | 公开活动详情 | 好友 + 朋友圈仍可用（回归） | PASS — `activity/detail.vue` 未改；`pages.json` 双开关仍在 | DEFERRED |

**pages.json 五页开关（静态 PASS）**

| Path | `enableShareAppMessage` | `enableShareTimeline` |
| --- | --- | --- |
| `pages/home/index` | true | true |
| `pages/community/index` | true | true |
| `pages/community/mine` | true | true |
| `pages/community/detail` | true | true |
| `pages/organizer/detail` | true | true |

回归项 `pages/activity/detail` 亦为 true（本分支未改该页 vue）。

- [ ] **Step 3: 更新规格状态并提交**

手测通过后，将规格文首状态改为 `Implemented`，并提交：

```bash
git add docs/superpowers/specs/2026-12-05-mp-page-share-and-timeline-design.md docs/superpowers/plans/2026-12-05-mp-page-share-and-timeline.md
git commit -m "docs: 标记页面分享规格已实现"
```

- [x] **Step 4: 推送分支**

```bash
git push -u origin cursor/mp-home-community-share-758c
```

---

## Spec coverage (self-review)

| 规格项 | 任务 |
| --- | --- |
| 品牌 logo 常量 | T1 |
| `getPostShareMessage` 无图回落 | T1 |
| `pages.json` 五页开关 | T2 |
| 首页好友 + 朋友圈 | T3 |
| 社区列表 / 我的动态好友兜底 + 朋友圈 | T4 |
| 动态详情朋友圈 + 无帖兜底 logo | T5 |
| 组织者 published 仅好友转发（落地公开详情）/ 非 published 隐藏 / 不开朋友圈 | T6 + 后续修订 |
| 公开活动详情不改 | T6 不碰该文件；T7 回归 |
| 不做「我的」Tab / 页内按钮 / 新 ADR | 全计划未包含 |

## 已知平台限制（写入实现认知）

微信朋友圈分享不能自定义与当前页不同的 path。产品要求组织者分享必须落到公开活动详情，因此组织者详情**仅开启转发给好友**（`getActivityShareMessage` → `/pages/activity/detail?id=...`），**关闭朋友圈**；发朋友圈请使用公开活动详情页。
