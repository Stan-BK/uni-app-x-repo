# 活动地点打开地图设计规格

- **日期：** 2026-12-04
- **状态：** Implemented（代码与人工手测均已完成，2026-12-04 验证通过）
- **关联 ADR：** 无（不涉及跨模块选型、状态机、权限、支付）
- **实现计划：** [docs/superpowers/plans/2026-12-04-activity-place-map.md](../plans/2026-12-04-activity-place-map.md)
- **范围：** 小程序活动详情页的「地点」可点击，打开系统地图；无坐标或无法打开时复制地址。

## 1. 目标

活动详情页的地点文字可点击。小程序内打开系统地图并定位到活动地点。没有坐标、H5 不支持或打开失败时，复制地址并给出提示。

成功标准：
- 有坐标的活动，点击地点能打开地图并显示活动名称与地址。
- 没有坐标的历史活动，点击地点会复制地址，并提示「暂无地图坐标，已复制地址」。
- 地点为空时，地点行显示「—」，不可点击。
- 后端、数据库和公开接口契约不变。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 范围 | 仅活动详情页 `pages/activity/detail.vue` |
| 无坐标 | 复制地址到剪贴板，并 toast 提示 |
| H5 | 统一走适配层：调用 `uni.openLocation`，若不支持或失败则降级复制地址 |
| 实现位置 | 新增 `apps/mp/src/adapters/map.ts`，页面只调用适配函数 |
| 坐标来源 | 发布页 `uni.chooseLocation` 保存的 `placeLat` / `placeLng`（GCJ-02） |
| 后端 | 不改；`GET /public/activities/:id` 已返回 `placeLat` / `placeLng` |
| ADR | 不新建 |

## 3. 方案

采用适配层方案。

- **方案 A（不采用）：** 直接写在 `detail.vue` 中。改动最少，但 H5 降级和平台判断会散落在业务页，不符合「平台差异走适配层」的仓库规则。
- **方案 B（采用）：** 新增 `adapters/map.ts`，页面只调用一个函数。
- **方案 C（不采用）：** 抽成通用地点组件。当前只有一个使用点，属于过度设计。

## 4. 组件与接口

### 4.1 适配层 `apps/mp/src/adapters/map.ts`

```ts
export type PlaceOpenOutcome = "opened" | "copied" | "failed";

export interface ActivityPlace {
  name: string;
  lat?: number | null;
  lng?: number | null;
}

/** 坐标是否可用于地图：两者均为有限数字，且在经纬度范围内 */
export function hasValidPlaceCoords(p: ActivityPlace): boolean;

/** 打开地图；无有效坐标、不支持或失败时降级复制地址 */
export function openActivityPlace(p: ActivityPlace): Promise<PlaceOpenOutcome>;
```

行为：
1. 若 `hasValidPlaceCoords(p)` 为假，直接复制 `p.name`，返回 `copied`。
2. 否则调用 `uni.openLocation({ latitude: lat, longitude: lng, name: p.name, address: p.name, scale: 16 })`，成功返回 `opened`。
3. `openLocation` 失败（包括 H5 不支持）时，复制 `p.name`，返回 `copied`。
4. 复制也失败时返回 `failed`。

复制使用 `uni.setClipboardData({ data })`。

`hasValidPlaceCoords` 为纯函数，不依赖 `uni` 全局对象，便于后续补单测。

### 4.2 详情页 `apps/mp/src/pages/activity/detail.vue`

- 地点行（`meta-row`）的值增加点击事件，调用 `onOpenPlace`。
- `onOpenPlace` 内部调用 `openActivityPlace({ name: activity.place, lat: activity.placeLat, lng: activity.placeLng })`，并按结果提示。页面用 `hasValidPlaceCoords` 区分文案，适配层不关心文案：
  - `opened`：不提示。
  - `copied` 且 `!hasValidPlaceCoords`：toast「暂无地图坐标，已复制地址」。
  - `copied` 且 `hasValidPlaceCoords`：toast「地图打开失败，已复制地址」。
  - `failed`：toast「打开地图失败」。
- 地点为空（`activity.place` 为空）时，不绑定点击，显示「—」。

### 4.3 样式

地点值使用品牌色 `$ed-color-brand`，并加下划线，表示可点击。不新增图标。

## 5. 数据流

```
GET /public/activities/:id
  -> PublicActivity { place, placeLat, placeLng }
  -> detail.vue onOpenPlace
  -> adapters/map.ts openActivityPlace
  -> uni.openLocation（小程序）或 uni.setClipboardData（降级）
```

## 6. 错误处理

- 不弹阻塞式错误框。无坐标、不支持、打开失败都走降级复制，并用 toast 说明。
- 不向用户展示经纬度，不写日志，不新增埋点。

## 7. 验证

`apps/mp` 目前没有测试框架，本次不引入。验证方式如下：

- `pnpm --filter mp type-check` 通过（`vue-tsc --noEmit`）。
- `build:mp-weixin` 构建通过。
- 微信开发者工具手测：
  - 有坐标：能打开地图，显示活动名称和地址。
  - 无坐标：复制地址，并出现正确 toast。
  - 拒绝位置权限的场景：`openLocation` 通常不需要位置权限，需确认是否仍能打开；若失败则应降级复制。
  - 地点为空：不可点击。
- H5 端实测：确认 `uni.openLocation` 是否可用；不可用时确认降级复制生效。

## 8. 非目标

- 报名页、我的报名、组织者详情、社区动态卡片中的地点。
- 后端改动、数据库迁移、接口变更。
- 历史活动坐标补录。
- 发布页的选点逻辑（已存在，不改）。
- 通用地点组件、地图 SDK 集成、路线规划、距离计算。

## 9. 文档同步清单

- [x] `docs/roadmap.md` 新增 P1-7，代码项已勾选。
- [x] 本 spec 状态改为 Implemented（代码与人工手测均已完成）。

## 10. 验收

- 详情页有坐标的活动，点击地点能打开地图。
- 详情页无坐标的活动，点击地点复制地址并提示。
- 地点为空时不可点击。
- `type-check` 与 `build:mp-weixin` 通过。
- H5 降级路径经实测确认。
