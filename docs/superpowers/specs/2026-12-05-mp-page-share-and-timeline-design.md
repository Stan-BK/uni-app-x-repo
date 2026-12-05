# 小程序页面转发与朋友圈设计规格

- **日期：** 2026-12-05
- **状态：** Approved
- **关联 ADR：** 无新建；行为对齐 [ADR-0006](../../adr/0006-activity-discovery-and-public-visibility.md)（活动分享）、[ADR-0016](../../adr/0016-community-feed.md)（动态仅微信分享、无站内转发）
- **范围：** 小程序首页、社区列表、我的动态、动态详情、组织者活动详情的右上角分享；公开活动详情已具备能力，本规格不改其行为。我的动态与组织者详情仅好友转发（不开朋友圈）。

## 1. 目标

补齐若干页面的微信分享能力：首页可转发与发朋友圈；社区列表补开好友转发与朋友圈；我的动态仅好友转发；动态详情支持朋友圈；组织者已上架详情仅转发好友（落地公开活动详情）。

成功标准：
- 首页右上角可转好友、可发朋友圈；卡片标题「发现活动」，封面为品牌 logo；打开后进入首页。
- 社区列表：卡片「分享」仍转发该动态详情；右上角菜单转发兜底到社区入口；可发朋友圈（社区入口 + 品牌 logo）。
- 我的动态：卡片/菜单可转好友（菜单兜底社区入口）；**不开朋友圈**（避免落到需登录的 mine 页）。
- 动态详情可发朋友圈；打开后进入对应动态详情；无动态或无图时使用品牌 logo 兜底。
- 组织者详情仅 `lifecycle=published` 显示「转发给好友」；卡片 path 必须为公开活动详情 `/pages/activity/detail?id=...`，**禁止**落到组织者详情。因微信朋友圈无法自定义与当前页不同的 path，组织者详情**不开朋友圈**（发朋友圈请走公开活动详情页）。
- 非 `published` 隐藏转发，不允许分享。
- 公开活动详情行为不变（仍支持好友 + 朋友圈）。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 入口 | 仅右上角菜单（及社区卡片既有 `open-type="share"`）；不新增页内分享按钮 |
| 首页好友 / 朋友圈 | 标题「发现活动」；好友 path `/pages/home/index`；封面品牌 logo |
| 社区列表 / 我的动态 · 好友 | 卡片带 `data-id` 时分享该动态；菜单无 id 时兜底 `{ title: "社区", path: "/pages/community/index", imageUrl: logo }` |
| 社区列表 · 朋友圈 | `{ title: "社区", imageUrl: logo }`；单条动态发朋友圈走详情页 |
| 我的动态 · 朋友圈 | **不开**（微信限制会落到 mine；发朋友圈走社区列表或动态详情） |
| 动态详情 · 朋友圈 | 有动态：标题与 `getPostShareMessage` 一致，`query: id=<id>`，封面优先动态首图否则 logo；无动态：`{ title: "社区", imageUrl: logo }` |
| 动态 / 列表分享无图 | 补品牌 logo 为 `imageUrl` |
| 组织者详情 | 仅 `published` 可**转发给好友**；内容用 `getActivityShareMessage`（path = 公开活动详情）。**不开朋友圈**（微信限制无法改落地 path）。非 `published` **不允许分享**（`hideShareMenu`） |
| 品牌 logo URL | `https://juyouu.oss-cn-shenzhen.aliyuncs.com/avatars/juyouu_logo.png`，在 `adapters/share.ts` 导出常量复用 |
| 适配层抽取 | 不新增 `getHomeShareMessage` 等强制封装；首页可在页面内返回固定对象，但 logo 常量与无图回落放适配层 |
| ADR | 不新建；不改变「仅 published 活动可分享活动本体」等既有规则 |
| 不做 | 「我的」报名 Tab 分享；组织者详情页内分享按钮；站内转发实体；改公开活动详情逻辑 |

## 3. 方案

采用「页面开关 + 页面回调 + 适配层常量/无图回落」最小方案。

- **方案 A（不采用）：** 仅改 `pages.json` 开关、不写朋友圈回调。朋友圈菜单可能出现但内容不可控或无效。
- **方案 B（采用）：** 各目标页按需开启分享开关并补齐回调；组织者详情与「我的动态」仅好友转发、不开朋友圈；logo 与动态无图回落集中在 `share.ts`。
- **方案 C（不采用）：** 把首页/社区入口分享全部抽成适配层函数。本次调用点少，过度封装。

## 4. 组件与接口

### 4.1 `apps/mp/src/adapters/share.ts`

- 新增导出常量，例如：
  ```ts
  export const BRAND_SHARE_IMAGE_URL =
    "https://juyouu.oss-cn-shenzhen.aliyuncs.com/avatars/juyouu_logo.png";
  ```
- 调整 `getPostShareMessage`：无首图时设置 `imageUrl: BRAND_SHARE_IMAGE_URL`（好友与朋友圈共用）。
- 活动分享 `getActivityShareMessage` 保持现状（有封面才带 `imageUrl`）；组织者 `published` 复用该函数。不在此规格要求活动无封面时强制 logo（公开详情既有行为不变）；若实现时为统一兜底给活动无封面也补 logo，须在计划中单列并手测公开详情卡片。

### 4.2 `apps/mp/src/pages.json`

| path | 新增 / 确认 |
| --- | --- |
| `pages/home/index` | `enableShareAppMessage`、`enableShareTimeline` |
| `pages/community/index` | 同上（此前好友回调有、开关缺失） |
| `pages/community/mine` | 仅 `enableShareAppMessage`（**不开** `enableShareTimeline`） |
| `pages/community/detail` | 补 `enableShareTimeline`（已有好友开关） |
| `pages/organizer/detail` | 仅 `enableShareAppMessage`（**不开** `enableShareTimeline`） |

### 4.3 页面回调

**首页 `pages/home/index.vue`**
- `onShareAppMessage` → `{ title: "发现活动", path: "/pages/home/index", imageUrl: BRAND_SHARE_IMAGE_URL }`
- `onShareTimeline` → `{ title: "发现活动", imageUrl: BRAND_SHARE_IMAGE_URL }`

**社区列表**
- 保留现有 `onShareAppMessage`（按 `dataset.id` 找帖；否则社区兜底）；兜底与帖子无图场景带 logo。
- 新增 `onShareTimeline` → `{ title: "社区", imageUrl: BRAND_SHARE_IMAGE_URL }`

**我的动态**
- 保留 `onShareAppMessage`（同上，菜单兜底进社区列表）。
- **不注册** `onShareTimeline`；`onShow` 时 `hideShareMenu(shareTimeline)`。

**动态详情**
- 保留现有 `onShareAppMessage`。
- 新增 `onShareTimeline`：有帖则 title / `query: id=...` / imageUrl（来自 `getPostShareMessage`）；无帖则社区 + logo。

**组织者详情 `pages/organizer/detail.vue`**
- 活动加载成功且 `canShareActivity(activity)`（即 `lifecycle === "published"`）时 `uni.showShareMenu`（**仅** `shareAppMessage`），并 `hideShareMenu` 隐藏 `shareTimeline`；否则隐藏转发。
- 仅注册 `onShareAppMessage`：可分享时返回 `getActivityShareMessage`（path 必须为 `/pages/activity/detail?id=...`）。不可分享时以隐藏菜单为主；若回调仍被触发，返回 `{ title: "活动", path: "/pages/home/index", imageUrl: logo }`，**禁止**带上该活动 id、标题或封面。
- **不注册** `onShareTimeline`。发朋友圈请使用公开活动详情页。

## 5. 错误与边界

- 社区 Feed 未登录：列表页本就不拉数据；菜单分享仍可为社区入口 + logo（拉新）；不要求登录才能打开分享菜单。
- 动态已删除 / 详情无帖：朋友圈与好友兜底「社区」+ logo，不分享已删正文。
- 组织者详情从草稿切到发布（或反向）：须在数据刷新后重新 `show`/`hide` 转发菜单。
- 微信朋友圈分享无法携带卡片 `open-type` 的 `dataset`：列表页朋友圈不尝试分享单帖。
- 微信朋友圈无法自定义与当前页不同的 path：组织者详情与「我的动态」因此不开朋友圈。

## 6. 测试要点

- 首页：好友卡片标题与 logo；朋友圈标题与 logo；打开进首页。
- 社区列表：卡片分享进动态详情；菜单分享进社区；朋友圈进社区。
- 我的动态：可转发好友（菜单兜底进社区）；无朋友圈入口。
- 动态详情：朋友圈打开带正确 id；无图用 logo。
- 组织者详情：已上架仅有「转发」、无「朋友圈」；转发卡片打开**公开**活动详情；草稿/下架等无分享菜单。
- 回归：公开活动详情好友 + 朋友圈仍可用。

## 7. 不在范围

- 「我的」Tab（`pages/mine/registrations`）分享
- 站内转发、分享计数 API
- H5 Web Share 专项改动（首页本规格以 MP 右上角为准）
- 新建 ADR、后端接口变更
