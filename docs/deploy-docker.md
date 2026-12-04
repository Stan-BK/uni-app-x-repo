# 空机器：Docker + Caddy + Nginx 单机

对应 [ADR-0010](./adr/0010-backend-ops-stack.md)、[ADR-0018](./adr/0018-caddy-automatic-https.md) 与 [Caddy 规格](./superpowers/specs/2026-11-30-caddy-automatic-https-design.md)。未设置域名时只有 HTTP。设置 `CADDY_DOMAIN` 后由 Caddy 自动 HTTPS，证书可以导出。OSS 与微信支付均为可选配置（见第 13、14 节），不构建 Admin 镜像、不含业务 CDN。管理后台是宿主机上的静态文件，由 Nginx 提供 `/admin/`。

**推荐入口：** `./deploy/ctl.sh`（初次部署与发版短停机统一走脚本）。底层仍是 Compose，排障时可直接用 `docker compose`。

## 1. 安装

安装 Docker Engine 与 Compose 插件。确认：

```bash
docker version
docker compose version
```

## 2. 配置

```bash
cp deploy/.env.example deploy/.env
```

至少修改 `POSTGRES_PASSWORD`、`JWT_USER_SECRET`、`JWT_ADMIN_SECRET`。`DATABASE_URL` 的用户/密码/库名必须与 `POSTGRES_*` 一致，主机名保持 `postgres`。

`PUBLIC_API_BASE` 在只有本机访问时用 `http://127.0.0.1/api`；局域网真机预览改成 `http://<宿主机局域网IP>/api`（无尾斜杠）。域名和证书就绪后改为 `https://<CADDY_DOMAIN>/api`。

`CADDY_DOMAIN` 留空则不申请证书。要公网 HTTPS 时再填写域名，并建议同时填写 `CADDY_ACME_EMAIL`。说明见第 11 节。

`AUTH_DEV_BYPASS` 保持空。只有要跑 API 冒烟时才设为 `true`。

`ADMIN_DIST_DIR` 留空即可。生产机上的 `/opt/activity/admin-dist` 会作为管理后台静态目录。本机没有这个目录时见第 12 节。Postgres 只在宿主机回环发布 `5432`，也见第 12 节。

不要把 `deploy/.env` 提交进 git。不要把 `deploy/caddy/export/` 里的证书或私钥提交进 git。

若宿主机 80 或 443 已被占用，先停掉占用进程，不要改 compose 端口。日常 `pnpm` 开发 api / admin / 小程序不启动这份 Compose。

## 3. 镜像从哪来

`api` 服务同时写了 `image` 和 `build`。`./deploy/ctl.sh` 的 `bootstrap` / `release` / `up` 按下面规则二选一：

| 条件 | 行为 |
| --- | --- |
| 未设置 `API_IMAGE`（默认） | 本机 **build**：`up -d --build`。与原来的发版相同 |
| `API_IMAGE` 为仓库引用，或显式 `--pull` | **pull**：`compose pull api` → `docker pull` → `up -d --no-build` |
| 显式 `--build` | 即使 `.env` 里有 `API_IMAGE`，也在本机构建 |

`API_IMAGE` 写在当前 shell 时，优先于 `deploy/.env`。留空示例见 `deploy/.env.example`。

```bash
# 现有路径：ECS / 本机编译
./deploy/ctl.sh release

# 云效已把镜像推到 ACR 之后。ECS 用 VPC 域名拉取（没有 API_IMAGE 会失败，不会退回本机构建）
API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:<tag> \
  ./deploy/ctl.sh release --pull
```

生产流水线用 `--pull` 或 `./deploy/ecs-pull-release.sh`。不要在变量可能没注入时裸跑 `./deploy/ctl.sh release`，否则会退回在 ECS 上构建。

拉取步骤、ACR 登录和云效 Flow 字段见 [yunxiao-acr.md](./yunxiao-acr.md)。

本机构建时镜像会打上本地标签 `activity-api:local`（设置了 `API_IMAGE` 时，标签就是该引用，且不会 push）。`pull_policy` 默认 `never`，避免去仓库拉这个本地标签。`up --build` 仍会重新构建。

## 4. API 镜像构建（本机 / ECS）

`apps/api/Dockerfile` 用 BuildKit 缓存挂载（`RUN --mount=type=cache`）保存 pnpm store，构建需要 BuildKit：

- `./deploy/ctl.sh` 和 `docker compose build`（Compose V2）默认走 BuildKit，不用额外开关。
- 直接 `docker build` 时加上 `DOCKER_BUILDKIT=1`（Docker 23+ 默认已开启）。`DOCKER_BUILDKIT=0` 会在解析 `--mount` 时失败。
- Dockerfile 不写 `# syntax=docker/dockerfile:1`。Docker 23+ 自带的 Dockerfile 前端已经支持 cache mount，写上这行会去 Docker Hub 拉前端镜像。云效 cn-shenzhen 构建机访问 registry-1.docker.io 会超时。

基础镜像默认是 `docker.m.daocloud.io/library/node:20-bookworm-slim`（构建参数 `NODE_IMAGE`）。这是 DaoCloud 对官方 `library/node:20-bookworm-slim` 的同步，云效和国内 ECS 都不必为这一层访问 Docker Hub。本机若 DaoCloud 不可达、但能访问 Docker Hub，把 `NODE_IMAGE` 设为 `node:20-bookworm-slim`。

镜像里的 `pnpm install` / `corepack prepare` 默认使用 `https://registry.npmmirror.com`（构建参数 `NPM_REGISTRY`）。`deploy/npmrc` 只在镜像构建时复制为 `/app/.npmrc`，用来指定 pnpm store 和 `deploy-all-files`。仓库根 `.npmrc` 不改，本机 `pnpm install` 不会被切到国内源。

换源、或改回 Docker Hub 基础镜像：

```bash
DOCKER_BUILDKIT=1 docker build -f apps/api/Dockerfile \
  --build-arg NODE_IMAGE=node:20-bookworm-slim \
  --build-arg NPM_REGISTRY=https://registry.npmjs.org \
  -t activity-api .
```

`./deploy/ctl.sh release --build` 与 `docker compose build` 默认也用这个镜像。Compose 会把环境变量 `NODE_IMAGE` 传给构建；要在这次本机构建里改回 Docker Hub：

```bash
NODE_IMAGE=node:20-bookworm-slim ./deploy/ctl.sh release --build
```

依赖清单不变时，安装层会命中 Docker 层缓存，不再访问 registry。安装层需要重跑时，BuildKit 挂载的 pnpm store 仍复用已下载的包。这份 store 不进镜像层：换一台新 ECS 时第一次构建仍会下载（走上面的源），之后再构建会变快。`docker builder prune` 会清掉层缓存和这份 store。

运行阶段不再做第二次 `pnpm install`。构建期 `pnpm deploy` 产出 `/app/apps/api`（含 devDependency 中的 Prisma CLI）。容器启动仍由 `deploy/api-entrypoint.sh` 执行 `prisma migrate deploy`，HEALTHCHECK 不变。

## 5. 初次部署

```bash
./deploy/ctl.sh bootstrap
```

未设置 `API_IMAGE` 时：确保维护窗关闭 → `up -d --build` → 等 api 容器 `healthy` → 公网 `GET /api/health`。

已设置 `API_IMAGE` 时改为拉取该镜像再启动。bootstrap 会先关掉维护窗。首次上机器也可以：

```bash
API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:<tag> \
  ./deploy/ctl.sh bootstrap --pull
```

未设置 `CADDY_DOMAIN` 时：脚本退出 0；`curl -sS http://127.0.0.1/` 为 `ok`；`/api/health` 含 `"status":"ok"`。

设置了域名时，探活改为 `https://<域名>/api/health`（脚本用 `--resolve` 打到本机 443）。证书还在签发时会重试，直到 `WAIT_TIMEOUT_SEC`。

## 6. 发版（短停机 + 维护码）

```bash
./deploy/ctl.sh release
```

流程：

1. 打开维护窗（`deploy/nginx/runtime/maintenance.on`）并 reload Nginx  
2. 对外 `/api/*`（**含** `/api/health`）返回 **503**  
   `{"code":"MAINTENANCE","message":"系统升级中，请稍后再试"}`（`Retry-After: 60`）  
3. 本机构建：`up -d --build`。拉取模式：`compose pull api`，再用 `docker pull` 确认引用已在本地，然后 `up -d --no-build`。容器启动仍由 `deploy/api-entrypoint.sh` 执行 `prisma migrate deploy`  
4. **只**等容器内 HEALTHCHECK 变 `healthy`（不看公网 health）  
5. 关闭维护窗（再次 reload Nginx，让它解析到新的 api 容器）→ 公网探活  

`compose pull` 在服务同时写了 `build` 时，拉取失败也可能退出码为 0。所以 pull 模式接着执行 `docker pull "$API_IMAGE"`，用这次的退出码决定发版是否继续。镜像已经在本地时，第二次只做清单核对。

小程序 / Admin 请求层识别 `code: MAINTENANCE` 后会节流提示「系统升级中…」（见 `SystemErrorCode`、`apps/mp/src/utils/request.ts`、`apps/admin/src/api/http.ts`）。

发版中途失败时维护窗会保持开启（对外仍 503）。排障后可：

```bash
./deploy/ctl.sh logs api
./deploy/ctl.sh health
./deploy/ctl.sh release          # 重试，或
./deploy/ctl.sh maintenance off  # 确认已就绪后手动恢复
```

## 7. 常用命令

```bash
./deploy/ctl.sh help
./deploy/ctl.sh up                 # 按 API_IMAGE 构建或拉取，不切维护窗
./deploy/ctl.sh up --build         # 强制本机构建
./deploy/ctl.sh release --pull     # 强制拉取；必须有 API_IMAGE
./deploy/ctl.sh release --build    # 强制本机构建（.env 里即使写了 API_IMAGE）
./deploy/ctl.sh down               # 停栈，保留 volume
./deploy/ctl.sh logs api           # 跟踪日志
./deploy/ctl.sh maintenance on|off|status
./deploy/ctl.sh health             # 维护状态 + compose ps + 公网探活
./deploy/ctl.sh certs              # 导出已签发的证书和私钥（需 CADDY_DOMAIN）
journalctl CONTAINER_NAME=<容器名> --since "1 hour ago"   # 容器日志（journald，保留 30 天，见第 16 节）
```

可选环境变量：`PUBLIC_PROBE_BASE`（未设置时，无域名用 `http://127.0.0.1`，有域名用 `https://<CADDY_DOMAIN>`）、`WAIT_TIMEOUT_SEC`（默认 300，也用于等待证书签发）。

## 8. 可选冒烟

需本机 Node / pnpm，且临时打开 `AUTH_DEV_BYPASS=true` 后重启 api：

```bash
./deploy/ctl.sh up
# 编辑 deploy/.env 设 AUTH_DEV_BYPASS=true 后再 up，或 compose restart api
API_BASE=http://127.0.0.1/api pnpm --filter @activity/api smoke
```

跑完把 `AUTH_DEV_BYPASS` 改回空并 `./deploy/ctl.sh up`。

## 9. 等价底层命令（排障）

这些命令不经过 `ctl.sh`。本机没有 `/opt/activity/admin-dist` 时，先设置 `ADMIN_DIST_DIR=./admin-dist`，否则 Compose 会按默认值去挂那个生产路径。见第 12 节。

本机构建：

```bash
API_PULL_POLICY=never docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

从 ACR 拉取。cn-shenzhen 的 ECS 用 VPC 域名（先 `docker login --username=stan_bk crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com`，密码不要写入仓库）。云效推送用公网域名，见 [yunxiao-acr.md](./yunxiao-acr.md)。

```bash
export API_IMAGE=crpi-zpeirnr1a18s4043-vpc.cn-shenzhen.personal.cr.aliyuncs.com/juyouu/deploy-api:<tag>
API_PULL_POLICY=always docker compose -f deploy/docker-compose.yml --env-file deploy/.env pull api
docker pull "$API_IMAGE"
API_PULL_POLICY=never docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-build
```

日志：

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs -f api
docker compose -f deploy/docker-compose.yml --env-file deploy/.env down
```

`down` 默认保留 volume。`down -v` 会删除 Postgres 数据、封面上传，以及 Caddy 数据卷里的账户和证书。证书删掉后要重新向 Let's Encrypt 申请，有速率限制。确认后再用。

## 10. 云效 Flow

构建在云效、ECS 只拉取的清单和主机脚本见 [yunxiao-acr.md](./yunxiao-acr.md)。运行时仍是这一份 Compose（Postgres + api + Nginx + Caddy），不在服务器上 `pnpm install` / `docker build`。Caddy 用官方镜像，不进 API 镜像。

## 11. HTTPS（Caddy）

Caddy 挡在 Nginx 前面。Nginx 仍反代 `api:3000`，维护窗逻辑不变。只有 Caddy 把 **80** 和 **443** 发布到宿主机。证书在命名卷 `caddy_data` 里，容器路径是 `/data`，重启还在。

### 11.1 还没有域名时

`CADDY_DOMAIN` 留空，按第 5 节启动。入口仍是 `http://127.0.0.1`。443 端口会占用，但没有 TLS 站点，也不会去连 Let's Encrypt。

### 11.2 打开自动 HTTPS

1. 在 `deploy/.env` 设置 `CADDY_DOMAIN`（只要主机名，例如 `api.example.com`，不要写 `https://`）。建议同时设置 `CADDY_ACME_EMAIL`。
2. 把该域名的 **A / AAAA 记录指到这台机器的公网 IP**。不要指到 CDN，不要开 CDN 的代理（橙云一类）。HTTP-01 的校验请求必须从公网直接打到这台机器的 80 端口。域名已经在 CDN 后面时，校验到不了源站，Caddy 会一直签不下来。
3. 安全组 / 防火墙放行 **TCP 80 和 TCP 443**。80 用来完成校验和跳转，443 用来提供 HTTPS。
4. 把 `PUBLIC_API_BASE` 改成 `https://<CADDY_DOMAIN>/api`（无尾斜杠）。
5. 启动或重载栈：

```bash
./deploy/ctl.sh up
./deploy/ctl.sh logs caddy
```

签发成功后：

```bash
curl -sS https://<CADDY_DOMAIN>/api/health
```

`./deploy/ctl.sh bootstrap` / `release` 在设置了域名后，会向 `https://<域名>/api/health` 探活，并用 `--resolve` 把这个名字指到 `127.0.0.1:443`，这样不依赖机器能否从公网地址回环访问自己。探活通过只说明本机 443 和证书名是好的。公网是否放行，要看 Caddy 日志里 ACME 是否成功，或从另一台机器访问。

国内机器若拉不动 `caddy:2-alpine`，设置 `CADDY_IMAGE`（示例见 `deploy/.env.example`）后再 `up`。

联调不想碰生产额度时，可把 `CADDY_ACME_CA` 设为 `https://acme-staging-v02.api.letsencrypt.org/directory`。staging 证书不受浏览器信任，不要上传到生产 CDN。

### 11.3 证书在哪，怎么复制给 CDN

卷内（issuer 目录名随 CA 变化；下面是 Let's Encrypt 生产目录）：

```text
/data/caddy/certificates/acme-v02.api.letsencrypt.org-directory/<域名>/<域名>.crt
/data/caddy/certificates/acme-v02.api.letsencrypt.org-directory/<域名>/<域名>.key
```

`.crt` 是证书链（叶子证书在前，后面是中间证书），`.key` 是私钥。

导出到仓库工作区（已被 gitignore，模式 600 的是私钥）：

```bash
./deploy/ctl.sh certs
```

```text
deploy/caddy/export/<域名>/fullchain.crt
deploy/caddy/export/<域名>/privkey.key
```

把这两个文件交给 CDN 控制台的自定义证书。本仓库不接某一家 CDN 的上传 API。CDN 还没定时，不要把 DNS 厂商的 API token 写进 `.env` 或镜像。

也可以不经过脚本，直接在容器里查看：

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec caddy \
  ls /data/caddy/certificates
```

### 11.4 续期，以及 CDN 上的那一份

Let's Encrypt（以及 Caddy 可能改用的同类 ACME CA）签发的证书大约 **90 天**过期。Caddy 会在到期前自动续期，前提是 **HTTP-01 仍然打得到这台机器**：域名的 A/AAAA 继续指向源站，80 端口继续开放。续期后，卷里的 `.crt` / `.key` 会被新文件盖掉，路径不变。

CDN 上的副本 **不会**跟着变。每次续期之后都要再执行 `./deploy/ctl.sh certs`，把新的 `fullchain.crt` 和 `privkey.key` 重新上传到 CDN。可以在源站用 cron 定期跑导出命令，上传这一步仍是人工或你们自己的流程。

如果签发完成后把**同一个主机名**改指到 CDN，下次 HTTP-01 续期会失败，源站证书到期后 HTTPS 会中断。可选做法：

- 让 Caddy 使用的主机名一直指向源站（例如源站用 `origin.example.com` 签发，CDN 使用另一个对公众的名字，并上传导出的证书）；或
- 到期前把 DNS 临时指回源站，等 Caddy 续期成功，再导出并重新上传，然后把 DNS 改回去。

通配符证书和「域名只能留在 CDN 上」的场景需要 DNS-01。那要按选定的 DNS 厂商构建带插件的 Caddy 镜像，并在运行时注入 token。厂商还没定，所以 **DNS-01 没有接线**。不要为了预留插件把 token 写进仓库。

`deploy/nginx/certs/` 仍是空目录，不是 Caddy 的证书位置。

## 12. 回环 Postgres 与 /admin/ 静态文件

Caddy 仍是唯一把 **80** 和 **443** 发布到宿主机的服务。下面两项加在同一份 Compose 上。

### 12.1 Postgres 只监听回环

`postgres` 服务发布 `127.0.0.1:5432:5432`。API 继续走 Docker 网络里的主机名 `postgres:5432`，`DATABASE_URL` 不用改。宿主机上的 `psql`，以及 SSH 隧道，连 `127.0.0.1:5432`。这个端口不绑到公网网卡。

本机如果已经有 Postgres 占用 5432，Compose 会因端口冲突起不来。先停掉那个实例。日常 `pnpm` 开发不启动这份 Compose。

### 12.2 管理后台

Nginx 提供 `/admin/`。`/admin` 会 301 到 `/admin/`。找不到文件时回退到 `/admin/index.html`，与 `apps/admin` 的 Vite `base: "/admin/"` 一致。发版维护窗只挡 `/api/*`，不挡这些静态文件。不单独构建 Admin 镜像。

挂载哪一个目录：

| 情况 | 目录 |
| --- | --- |
| 未设置 `ADMIN_DIST_DIR`，且 `/opt/activity/admin-dist` 存在 | 该生产目录。`./deploy/ctl.sh` 与 Compose 的默认值一致 |
| 未设置，且生产目录不存在 | `./deploy/ctl.sh` 改挂仓库里的 `deploy/admin-dist`（空目录），避免 Docker 在本机创建 `/opt/activity` |
| 已设置 `ADMIN_DIST_DIR` | 使用该路径。相对路径相对于 `deploy/docker-compose.yml` |

直接跑 `docker compose -f deploy/docker-compose.yml` 时没有 `ctl.sh` 的回退。本机没有生产目录时，先执行 `ADMIN_DIST_DIR=./admin-dist`（或写进 `deploy/.env`）。

在构建机上生成静态文件，再拷到服务器（不进 API 镜像）：

```bash
pnpm --filter @activity/admin build
```

产物在 `apps/admin/dist`。生产环境把内容放到 `/opt/activity/admin-dist` 后启动或重载 Nginx。只更新这个目录里的文件时不必重建镜像。改了 `deploy/nginx/default.conf` 才需要让 Nginx 重新加载配置。

## 13. 对象存储（可选）

设计与计划见 [OSS 服务端直传设计](./superpowers/specs/2026-11-30-oss-server-upload-design.md)、[实现计划](./superpowers/plans/2026-11-30-oss-server-upload.md)。

- 在 `deploy/.env` 里**五项齐配**：`OSS_REGION`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`OSS_PUBLIC_BASE_URL`。缺任意一项，新上传仍落盘到 `uploads/`（compose 里的 `api_uploads` 卷）。`OSS_KEY_PREFIX` 可选，多环境共用一个 Bucket 时用（如 `prod/`）。
- `OSS_PUBLIC_BASE_URL` 填控制台的「Bucket 域名」，带 `https://`、无尾斜杠。Bucket 须为**公共读**，客户端直接用该域名下的 URL 展示图片。
- 小程序要在微信公众平台把 Bucket 域名加入 **downloadFile 合法域名**，否则真机上无法下载或预览。
- 改完 `deploy/.env` 须**重新发版 API**（`./deploy/ctl.sh release`），环境变量才会进容器。
- 历史上落在本地 `/api/uploads/…` 的文件**不保证**迁移到 OSS，新旧 URL 会并存。
- 没配 OSS 时走本地模式，返回给客户端的 URL 以 `PUBLIC_API_BASE` 为前缀。**未设置 `PUBLIC_API_BASE` 会回退到 `http://127.0.0.1:3000/api`**，真机访问不到。真机预览要把 `PUBLIC_API_BASE` 设成局域网 `http://<宿主机局域网IP>/api`。
- 业务 CDN 仍后置，当前直接用 Bucket 域名。

## 14. 微信支付公钥开闸（可选）

对应 [ADR-0014](./adr/0014-paid-registration-and-settlement.md)、[微信支付公钥模式验签设计](./superpowers/specs/2026-12-01-wechat-pay-public-key-verify-design.md)、[实现计划](./superpowers/plans/2026-12-01-wechat-pay-public-key-verify.md)。

| 变量 | 说明 |
| --- | --- |
| `WECHAT_PAY_MCH_ID` | 微信支付商户号 |
| `WECHAT_PAY_APP_ID` | 小程序 AppID，须与 `WEIXIN_APPID` 一致 |
| `WECHAT_PAY_MCH_SERIAL` | 商户 API 证书序列号（出站请求 `Authorization` 签名使用） |
| `WECHAT_PAY_PRIVATE_KEY` | 商户 API 私钥 PEM（在 `.env` 中可用单行 `\n` 转义） |
| `WECHAT_PAY_API_V3_KEY` | 32 字节 APIv3 密钥（支付回调解密使用） |
| `WECHAT_PAY_NOTIFY_URL` | 公网 HTTPS 支付回调地址，填 `https://<CADDY_DOMAIN>/api/payments/wechat/notify` |
| `WECHAT_PAY_PUBLIC_KEY` | 微信支付公钥 PEM（在 `.env` 中可用单行 `\n` 转义） |
| `WECHAT_PAY_PUBLIC_KEY_ID` | 微信支付公钥 ID，形如 `PUB_KEY_ID_…` |

1. 在微信支付商户平台「账户中心 → API 安全」下载微信支付公钥与公钥 ID（`PUB_KEY_ID_…`），在 `deploy/.env` 中配齐上表 8 项变量，并确保 `WECHAT_PAY_APP_ID` 与 `WEIXIN_APPID` 一致。缺任意一项时 API 仍可正常启动，免费活动不受影响，收费活动报名会返回 `PAYMENT_UNAVAILABLE` 并释放占位。
2. 先按第 11 节完成公网域名与 HTTPS 签发，再将回调地址设为 `WECHAT_PAY_NOTIFY_URL=https://<CADDY_DOMAIN>/api/payments/wechat/notify`。切勿将真实私钥、APIv3 密钥写入仓库。
3. 先将新版 API 代码与上述环境变量部署就绪，再前往微信支付商户平台**启用公钥模式**后测试真实支付与退款；若未在商户平台启用公钥模式，微信应答或回调签名头不会匹配配置的 `PUB_KEY_ID_…`，服务端验签会直接拒绝。
4. 每次修改 `deploy/.env` 后，执行 `./deploy/ctl.sh release`（或 `./deploy/ctl.sh up` 等现有重启/重建方式）使 `api` 容器重新加载环境变量。

## 15. 发布者提现（微信商家转账）

对应 [ADR-0020](./adr/0020-publisher-withdrawal.md)、[发布者提现设计](./superpowers/specs/2026-12-02-publisher-withdrawal-design.md) §10。提现复用第 14 节的 `WECHAT_PAY_*` 商户凭据与公钥验签，另需 4 项变量：

| 变量 | 说明 |
| --- | --- |
| `WECHAT_TRANSFER_SCENE_ID` | 商户平台申请的转账场景 ID（`transfer_scene_id`） |
| `WECHAT_TRANSFER_REPORT_JOB_CONTENT` | 报备「岗位类型」的内容（≤32 字）。1005 场景下代码固定发送 `info_type=岗位类型` |
| `WECHAT_TRANSFER_REPORT_PAY_CONTENT` | 报备「报酬说明」的内容（≤32 字）。1005 场景下代码固定发送 `info_type=报酬说明` |
| `WECHAT_TRANSFER_NOTIFY_URL` | 公网 HTTPS 转账回调地址，填 `https://<CADDY_DOMAIN>/api/payments/wechat/transfer-notify` |

1. **提现功能的生效条件**：上述 4 项 `WECHAT_TRANSFER_*` 与第 14 节的 7 项 `WECHAT_PAY_*` 须全部配齐。生产环境（API 镜像默认 `NODE_ENV=production`）缺任意一项时，**API 照常启动**，提现入口返回 `WITHDRAW_DISABLED`（503）且**不扣款**，免费活动与收费报名不受影响；日志会有 `ERROR` 提示。非生产环境缺失时回退 `FakeWechatTransfer`，仅供本地联调。绝不在生产回退假实现（否则会扣减用户余额却不真实打款）。
2. 上线前须在商户平台完成：开通「商家转账」、申请转账场景并填写报备信息、配置 `notify_url`；并确保商户号余额充足（不足时单据会停留在 `ACCEPTED` / `PROCESSING`，需运维关注）。
3. 每次修改 `deploy/.env` 后执行 `./deploy/ctl.sh release` 使 `api` 容器重新加载环境变量。
4. 真实转账、回调与 24 小时过期退回须在测试商户号上**人工验收**后才视为上线完成，见设计规格 §11。（已于 2026-12-04 完成人工验收。）

## 16. 容器日志（journald）

Compose 的 `postgres`、`api`、`nginx`、`caddy` 使用 `journald` 日志驱动，日志由宿主机 systemd-journald 保存。容器删除、`down`、重建、服务器重启后日志仍可查，保留 30 天。设计见 [容器日志保留设计](./superpowers/specs/2026-12-03-container-log-retention-design.md)。

### 16.1 宿主机前置（部署前执行一次）

```bash
sudo mkdir -p /var/log/journal
sudo systemd-tmpfiles --create --prefix /var/log/journal
sudo mkdir -p /etc/systemd/journald.conf.d
sudo tee /etc/systemd/journald.conf.d/activity.conf >/dev/null <<'EOF'
[Journal]
Storage=persistent
MaxRetentionSec=30day
EOF
sudo systemctl restart systemd-journald
```

`/var/log/journal` 不存在时 journald 只存内存，重启后丢失。

### 16.2 生效

修改 compose 后需要重建容器，建议放在维护窗口内：

```bash
./deploy/ctl.sh maintenance on
./deploy/ctl.sh up
./deploy/ctl.sh maintenance off
```

重建前容器里的旧日志（`json-file`）会随旧容器删除而消失，之后的日志由 journald 保留。

### 16.3 查看

```bash
docker ps --format '{{.Names}}'                                  # 查容器名
docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs -f api
journalctl CONTAINER_NAME=<容器名> -f
```
