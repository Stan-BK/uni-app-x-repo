# ADR-0018: 单机部署用 Caddy 自动 HTTPS，证书可导出

- **状态：** Implemented
- **日期：** 2026-11-30
- **决策人：** 生产部署需求（源站自动签发 TLS，并把证书副本交给尚未选定的 CDN）
- **关联：** [ADR-0010](./0010-backend-ops-stack.md)、[docs/deploy-docker.md](../deploy-docker.md)、[backend-ops-roadmap.md](../backend-ops-roadmap.md)

## 背景

单机 Compose 已用 Nginx 把 `/api` 反代到 `api:3000`，并在发版时用维护文件把 `/api/*` 切到 503。公网入口只有 80，没有证书。

生产机需要浏览器和微信合法域名可用的 HTTPS，并要能把签发结果复制出去给 CDN。CDN 厂商还没定，不能做某一家的上传集成。证书大约 90 天过期，源站必须自己续期，CDN 上的副本不会跟着变。

域名和 ACME 邮箱尚未提供。域名如果已经指到 CDN，HTTP-01 的校验请求到不了源站。

## 决策

1. 在现有 `deploy/docker-compose.yml` 里增加 **Caddy**，作为唯一发布 `80` 和 `443` 的服务。Nginx 不再映射宿主机端口，继续负责 `/api` 反代和维护窗。Caddy 反代到 `nginx:80`。
2. **`CADDY_DOMAIN` 为空**时，Caddy 关闭自动 HTTPS，只在 80 上提供 HTTP。本机 `./deploy/ctl.sh up` 与 `curl http://127.0.0.1/api/health` 保持原样。日常 `pnpm` 开发不走这份 Compose。
3. **`CADDY_DOMAIN` 为公网域名**时，Caddy 用 ACME **HTTP-01** 向 Let's Encrypt 生产目录申请证书并自动续期。邮箱用 `CADDY_ACME_EMAIL`（可空）。目录可用 `CADDY_ACME_CA` 覆盖（例如 staging）。二者都只来自环境变量，不写死域名，不提交私钥。
4. 证书放在命名卷 `caddy_data`（容器内 `/data`）。`./deploy/ctl.sh certs` 把叶子证书加中间链（`fullchain.crt`）和私钥（`privkey.key`）复制到 `deploy/caddy/export/<域名>/`。该目录被 gitignore。
5. **不做** DNS-01，**不**构建带 DNS 插件的自定义镜像，**不**接任何 CDN 上传 API。厂商和 token 都还没有；token 不能进仓库。

## 备选方案

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| A. Caddy 挡在现有 Nginx 前（本决策） | 维护窗、`/api` 反代、ctl.sh reload 都不变；证书自动续期 | 多一个容器；TLS 在 Caddy，Nginx 看到的仍是 HTTP |
| B. 用 Nginx 配证书，certbot 侧车续期 | 少一个反向代理 | 要重做续期与导出；和现有「不上 443」的 Nginx 配置缠在一起 |
| C. 另写一套只在生产启用的 Compose | 本地文件完全不动 | 两套栈容易漂移；端口合并不能干净地从 Nginx 上拿掉 80 |
| D. 现在就接 DNS-01 和某家 CDN | 域名已在 CDN 上时也能签发 | 厂商未定；插件和 token 会变成半成品 |

## 后果

- 正面：配好域名并把 A/AAAA 指到源站后，栈自己签发和续期。导出路径固定，CDN 换一家也不用改代码。
- 负面 / 跟进：Let's Encrypt 证书大约 **90 天**过期。Caddy 只在 HTTP-01 仍能到达源站时自动续期。CDN 副本要在每次续期后重新导出并上传。域名若改指 CDN，续期会失败，需把 DNS 指回源站或等后续单独做 DNS-01。`docker compose down -v` 会删掉 `caddy_data`。
- Nginx 把 `X-Forwarded-Proto` 继续传给 API，避免 TLS 终结后上游仍被当成 HTTP。

## 实现备注

- 涉及目录：`deploy/docker-compose.yml`、`deploy/caddy/`、`deploy/nginx/default.conf`、`deploy/ctl.sh`、`deploy/.env.example`、`docs/deploy-docker.md`。
- 验收要点：未设域名时渲染结果只有 `:80` 且 `auto_https off`，反代 `nginx:80`。设了域名时站点块指向同一上游，并默认 `acme_ca https://acme-v02.api.letsencrypt.org/directory`。Compose 里只有 Caddy 发布 `80` 和 `443`，数据卷为 `caddy_data`。`deploy/caddy/*.test.sh` 与 `deploy/ctl.test.sh` 不启动 Docker 即可跑。
