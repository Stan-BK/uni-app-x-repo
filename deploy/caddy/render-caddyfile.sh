#!/bin/sh
# 按环境变量写出 Caddyfile。
#   CADDY_DOMAIN      空：只监听 :80 并反代到 nginx，不申请证书
#                     非空：该主机名自动 HTTPS（ACME HTTP-01）
#   CADDY_ACME_EMAIL  可选，Let's Encrypt 账户邮箱
#   CADDY_ACME_CA     可选，默认 Let's Encrypt 生产目录
# 用法: render-caddyfile.sh [输出文件]
# 省略输出文件时写到 stdout。
set -eu

out="${1:-}"

die() {
  echo "error: $*" >&2
  exit 1
}

strip() {
  printf '%s' "$1" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'
}

domain="$(strip "${CADDY_DOMAIN:-}")"
email="$(strip "${CADDY_ACME_EMAIL:-}")"
ca="$(strip "${CADDY_ACME_CA:-}")"
domain="$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')"

# grep 按行匹配，只靠 ^...$ 挡不住「第一行是合法值、后面再写一段配置」。
reject_whitespace() {
  if printf '%s' "$1" | grep -q '[[:space:]]'; then
    die "$2"
  fi
}

reject_whitespace "$domain" "CADDY_DOMAIN 不能包含空白"
reject_whitespace "$email" "CADDY_ACME_EMAIL 不能包含空白"
reject_whitespace "$ca" "CADDY_ACME_CA 不能包含空白"

if [ -n "$domain" ]; then
  if [ "${#domain}" -gt 253 ]; then
    die "CADDY_DOMAIN 过长"
  fi
  case "$domain" in
    \**)
      die "通配符证书需要 DNS-01。当前只支持单主机名的 HTTP-01。DNS-01 尚未接线，见 docs/deploy-docker.md"
      ;;
  esac
  printf '%s' "$domain" | grep -Eq '^[0-9.]+$' \
    && die "CADDY_DOMAIN 不能是 IP。Let's Encrypt 不为 IP 地址签发证书"
  printf '%s' "$domain" | grep -Eq '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' \
    || die "CADDY_DOMAIN 必须是公网域名（例如 api.example.com）。本机 HTTP 请留空。当前: ${domain}"
  case "$domain" in
    localhost|*.localhost|*.local|*.test|*.invalid)
      die "CADDY_DOMAIN=${domain} 不能用于公网 ACME。本机 HTTP 请把 CADDY_DOMAIN 留空"
      ;;
  esac
fi

if [ -n "$email" ]; then
  printf '%s' "$email" | grep -Eq '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' \
    || die "CADDY_ACME_EMAIL 不是可用的邮箱"
fi

if [ -z "$ca" ]; then
  if [ -n "$domain" ]; then
    ca="https://acme-v02.api.letsencrypt.org/directory"
  fi
else
  # 只接受 host + 路径。问号、空白、引号、花括号都会被拒绝，避免写进 Caddyfile。
  printf '%s' "$ca" | grep -Eq '^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/+-]+)?$' \
    || die "CADDY_ACME_CA 必须是 https URL，且不能包含空白或 Caddyfile 语法"
fi

write_proxy_block() {
  # reverse_proxy 默认写入 X-Forwarded-For / X-Forwarded-Proto / X-Forwarded-Host。
  # 再显式 header_up 会被 Caddy 当成重复配置。Nginx 负责把协议头传给 API。
  printf '\treverse_proxy nginx:80\n'
}

render() {
  if [ -z "$domain" ]; then
    cat <<'EOF'
# 未设置 CADDY_DOMAIN：只做 HTTP 反代，不申请证书。
# 本机 ./deploy/ctl.sh up 与 curl http://127.0.0.1 保持可用。
{
	auto_https off
}

:80 {
EOF
    write_proxy_block
    printf '%s\n' "}"
    return
  fi

  printf '%s\n' "{"
  if [ -n "$email" ]; then
    printf '\temail %s\n' "$email"
  fi
  printf '\tacme_ca %s\n' "$ca"
  printf '%s\n' "}"
  printf '\n'
  printf '%s {\n' "$domain"
  write_proxy_block
  printf '%s\n' "}"
}

if [ -n "$out" ]; then
  render >"$out"
else
  render
fi
