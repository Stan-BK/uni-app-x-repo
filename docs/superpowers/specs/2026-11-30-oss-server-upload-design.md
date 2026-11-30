# 服务端直传阿里云 OSS 设计规格

- **日期：** 2026-11-30
- **状态：** Approved（实现计划见 [2026-11-30-oss-server-upload.md](../plans/2026-11-30-oss-server-upload.md)）
- **关联 ADR：** [0010](../../adr/0010-backend-ops-stack.md)（对象存储选型）；上传基线 [0012](../../adr/0012-user-profile-display.md)；社区媒体 [0016](../../adr/0016-community-feed.md)
- **关联：** `docs/backend-ops-roadmap.md` 阶段 B · 11D；`docs/技术栈.md` 对象存储行
- **范围：** 新上传改走 OSS（服务端直传）；本地无 `OSS_*` 时保持落盘
- **不在本期：** CDN、存量文件迁移、DB 旧 URL 改写、客户端预签名直传、私有 Bucket / 签名 URL、对象生命周期删除、MinIO

## 1. 目标

将活动封面、用户头像、社区图片的**新上传**从本机 `uploads/` 切到阿里云 OSS 公网读；客户端调用方式不变。

成功标准：

- 配齐 `OSS_*` 后，三类 `POST /me/uploads/*` 返回 `OSS_PUBLIC_BASE_URL` 下的 URL，对象出现在 Bucket。
- 未配置完整 `OSS_*` 时，行为与现网一致（落盘 + `{PUBLIC_API_BASE}/uploads/...`）。
- 社区发帖 / 评论图片 URL 校验同时接受本机路径与配置的 OSS 公网 origin。
- 生产需重新发版 API 并写入环境变量；微信小程序将 OSS 主机加入 downloadFile 合法域名。
- 历史本地 `/api/uploads/...` **不在验收范围**（按产品确认可挂掉）。

## 2. 已确认决策

| 项 | 结论 |
| --- | --- |
| 迁移范围 | 仅**新上传**；不做存量搬迁与 URL 改写 |
| 接入方式 | **服务端直传**：客户端仍 `POST /me/uploads/{cover\|avatar\|community}`，API 收文件后 put OSS |
| 公开访问 | **仅 OSS 公网域名**；本期不上 CDN |
| 资源类型 | 全切：`covers` / `avatars` / `community` |
| 历史本地图 | **不保证可访问** |
| 读权限 | Bucket（或前缀）**公共读**；路径带不可猜测 UUID |
| 本地开发 | 未配齐 `OSS_*` 仍落盘；配齐则走真实 OSS |
| 实现形态 | 存储适配层 + multer **memoryStorage** 后 put（非流式自定义 StorageEngine） |

## 3. 架构

```text
UploadsController（鉴权 / MIME / 大小不变）
  → multer memoryStorage
  → ObjectStorage.put(kind, buffer, ext, contentType)
       ├─ LocalDiskStorage（默认 / OSS 配置不完整）
       └─ OssStorage（OSS_* 齐备）
  → { url }
```

- 落点：`apps/api`（新建 storage 模块或挂在 `uploads/` 下）；不改 mp/admin 上传调用契约。
- SDK：阿里云官方 Node SDK（如 `ali-oss`）或等价；密钥仅服务端环境变量。
- 对象 Key：`{optionalPrefix}{covers|avatars|community}/{uuid}.{ext}`；MIME→扩展名规则与现网一致。

## 4. 配置

| 变量 | 必填（启用 OSS 时） | 说明 |
| --- | --- | --- |
| `OSS_REGION` | 是 | 如 `oss-cn-shenzhen` |
| `OSS_BUCKET` | 是 | Bucket 名 |
| `OSS_ACCESS_KEY_ID` | 是 | RAM 用户 AK |
| `OSS_ACCESS_KEY_SECRET` | 是 | 密钥 |
| `OSS_PUBLIC_BASE_URL` | 是 | 返回 URL 前缀，无尾斜杠，如 `https://bucket.oss-cn-shenzhen.aliyuncs.com` |
| `OSS_KEY_PREFIX` | 否 | 如 `prod/`，多环境共 Bucket 时区分 |

**启用规则：** 上述「必填」五项均非空 → 使用 `OssStorage`；任一缺失 → `LocalDiskStorage`（不因半配置启动失败，避免误伤本地；生产靠部署清单保证齐配）。

`deploy/.env.example` 与手册补充上述变量说明。

## 5. URL 与校验

### 5.1 上传响应

- OSS：`{OSS_PUBLIC_BASE_URL}/{key}`
- 本地：`{PUBLIC_API_BASE}/uploads/{kind}/{filename}`（与现网一致）

### 5.2 社区 `isCommunityUploadUrl`

在现有本机规则之外增加 OSS 分支：

- protocol `http:` / `https:`；无 userinfo / search / hash
- origin 必须等于 `OSS_PUBLIC_BASE_URL` 的 origin（未配置 OSS 公网基址则不做该分支）
- pathname 匹配 `/{optionalPrefix}community/{uuid}.{jpg|jpeg|png|webp|gif}`（大小写扩展名兼容与现网一致）
- 伪造其他主机即使路径形似 community 也拒绝

封面 `coverUrl`：业务侧仅存完整 URL 字符串，无路径白名单（与现状一致）。

头像 `PATCH /me`：现有 `isAllowedAvatarUrl` 只认 pathname 含 `/uploads/avatars/`。本期须扩展：在保留本机规则外，接受 `OSS_PUBLIC_BASE_URL` origin + `/{optionalPrefix}avatars/{uuid}.{ext}`（协议与禁止 query/hash/userinfo 与社区一致）。

## 6. 错误处理

| 情况 | 行为 |
| --- | --- |
| 未选文件 / MIME / 超限 | 现有 400 文案 |
| OSS put 失败 | 结构化日志；客户端通用「上传失败，请重试」（5xx）；不回传 AK / SDK 细节 |
| OSS 配置不完整 | 静默走本地盘 |

## 7. 发版与运维

**需要重新发版 API**（新镜像 + 环境变量）。步骤：

1. 创建/确认 Bucket：公共读（或前缀公共读）；服务端直传，浏览器 CORS 非必须
2. 构建发布 API；写入完整 `OSS_*`
3. 微信小程序后台：OSS 公网主机加入 **downloadFile 合法域名**（上传仍走 API 合法域名）
4. 冒烟：三类上传 → 对象在 Bucket → 小程序/Admin 可展示

可选后续（非本期）：去掉本机 `api_uploads` volume / Nginx 静态映射；挂 CDN 并改 `OSS_PUBLIC_BASE_URL`。

## 8. 测试与验收

**测试**

- 单元：storage 选择（完整 / 残缺配置）；`isCommunityUploadUrl`（本机通过、OSS origin 通过、错误 origin 拒绝）
- 控制器：mock `ObjectStorage`，断言三类接口 url 形态
- CI 不对真实阿里云做联调

**验收**

1. 无 `OSS_*`：三类上传仍本地 URL；社区校验通过
2. 齐配 `OSS_*`：对象进 Bucket；返回公网 URL；端上可展示
3. 伪造 OSS 域名的社区图 → 创建失败
4. 历史本地图不在验收范围

## 9. 文档跟进（实现时）

- 修订 ADR-0010「实现备注」：OSS 服务端直传已开闸；CDN 仍后置
- `backend-ops-roadmap.md` 阶段 B 存储行标注「上传已接 OSS，CDN 后置」
- ADR-0012 / 0016 中「OSS 后置」改为指向本切片（实现完成后）
- `docs/roadmap.md` 相关勾选（若有 OSS 条目）在合入时更新

## 10. 后果

- 正面：磁盘与多副本无共享盘问题缓解；符合阶段 B 对象存储选型；客户端契约稳定。
- 负面：生产依赖 OSS 可用性；历史本地图按决策可失效；图片流量经 API 内存（封面上限 5MB，可接受）。
- 跟进：CDN、存量迁移、私有读另立切片。
