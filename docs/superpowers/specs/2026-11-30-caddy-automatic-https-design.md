# Caddy 自动 HTTPS 与证书导出

- **日期：** 2026-11-30
- **状态：** Implemented
- **关联 ADR：** [0018](../../adr/0018-caddy-automatic-https.md)（Implemented）、[0010](../../adr/0010-backend-ops-stack.md)
- **手册：** [docs/deploy-docker.md](../../deploy-docker.md) 第 11 节

## 1. 目标

在现有单机 Compose（Postgres + api + Nginx）前加上 Caddy，使生产机可以自动申请并续期 TLS 证书，并把证书和私钥复制出来给尚未选定的 CDN。

不改小程序、Admin、API 业务代码。不接某一家 CDN 的上传接口。

## 2. 数据流

```text
客户端 :80 / :443
    → caddy（宿主机只在这里发布 80 和 443）
        → nginx:80（维护窗、GET / = ok、/admin/ 静态、/api/ 反代）
            → api:3000
```

`CADDY_DOMAIN` 为空时，Caddy 设置 `auto_https off`，只监听 `:80`。`curl http://127.0.0.1/api/health` 与现在一致。`443` 仍然发布，但没有 TLS 站点。

`CADDY_DOMAIN` 为公网主机名时，Caddy 对该名字启用自动 HTTPS，默认 ACME 目录为 Let's Encrypt 生产环境。HTTP-01 与 HTTP→HTTPS 跳转由 Caddy 处理，其余请求反代到 `nginx:80`，并带上 `X-Forwarded-Proto` / `X-Forwarded-Host`。Nginx 把协议头继续传给 API。

## 3. 配置

| 变量 | 空值 | 设置后 |
| --- | --- | --- |
| `CADDY_DOMAIN` | 只提供 HTTP | 该主机名自动 HTTPS |
| `CADDY_ACME_EMAIL` | 不写 `email` | Let's Encrypt 账户邮箱 |
| `CADDY_ACME_CA` | 生产目录 `https://acme-v02.api.letsencrypt.org/directory` | 覆盖目录（staging 仅用于联调） |
| `CADDY_IMAGE` | `caddy:2-alpine` | 镜像地址，例如 DaoCloud 同步 |

域名、邮箱、CA 在写入 Caddyfile 前做语法校验，避免把换行或 Caddyfile 片段注入配置。不接受 IP、`localhost`、通配符。通配符要 DNS-01，本次不接线。

## 4. 证书

- 持久化：卷 `caddy_data` → 容器 `/data`。Let's Encrypt 生产证书的常见路径是 `/data/caddy/certificates/acme-v02.api.letsencrypt.org-directory/<域名>/<域名>.crt` 与同名 `.key`。`.crt` 是证书链。
- 导出：`./deploy/ctl.sh certs` 在所有 issuer 目录里选该域名最新的一对文件，写到 `deploy/caddy/export/<域名>/fullchain.crt`（644）和 `privkey.key`（600）。目录被 gitignore。
- 有效期约 90 天。Caddy 在 HTTP-01 仍能到达源站时自动续期并覆盖卷内文件。CDN 副本要重新导出、重新上传。
- `down -v` 会删除卷，已签发的证书一并丢失。

## 5. 明确不做

- DNS-01 与任何 DNS 服务商 token。
- 按 CDN 厂商上传证书。
- 把 Caddy 或公网 HTTPS 塞进 `pnpm` 本地开发（api / admin / mp）。

域名已经指到 CDN 时，HTTP-01 会失败。签发和续期期间，这个主机名的 A/AAAA 必须指向源站，80 和 443 必须从公网到达 Caddy。操作步骤写在 `docs/deploy-docker.md`。
