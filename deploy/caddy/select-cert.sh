#!/bin/sh
# 在 Caddy 数据目录的一份拷贝里选出某域名最新的证书和私钥。
# 用法: select-cert.sh <certificates 根目录> <domain>
# 成功时打印两行：证书路径、私钥路径。
set -eu

if [ "$#" -ne 2 ]; then
  echo "usage: select-cert.sh <certificates-root> <domain>" >&2
  exit 2
fi

root="$1"
domain="$2"

if [ ! -d "$root" ]; then
  echo "error: 证书目录不存在: $root" >&2
  exit 1
fi

list="$(mktemp)"
trap 'rm -f "$list"' EXIT
find "$root" -type f -name "${domain}.crt" >"$list" 2>/dev/null || true

best_cert=""
best_key=""
best_mtime="-1"

while IFS= read -r cert; do
  [ -n "$cert" ] || continue
  dir="$(dirname "$cert")"
  base="$(basename "$dir")"
  [ "$base" = "$domain" ] || continue
  key="${dir}/${domain}.key"
  [ -f "$key" ] || continue
  mtime="$(stat -c '%Y' "$cert")"
  if [ "$mtime" -gt "$best_mtime" ]; then
    best_mtime="$mtime"
    best_cert="$cert"
    best_key="$key"
  fi
done <"$list"

if [ -z "$best_cert" ]; then
  echo "error: 没有找到 ${domain} 的证书和私钥。Caddy 可能还在申请，或 HTTP-01 没有到达这台机器。查看: ./deploy/ctl.sh logs caddy" >&2
  exit 1
fi

printf '%s\n' "$best_cert" "$best_key"
