#!/bin/sh
# 容器启动时按环境变量生成 Caddyfile，再以前台方式跑 Caddy（exec 以便收到停止信号）。
set -eu

here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
"$here/render-caddyfile.sh" /tmp/Caddyfile
exec caddy run --config /tmp/Caddyfile --adapter caddyfile
