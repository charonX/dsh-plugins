#!/bin/sh
# docs/verify/scripts/run.sh — 验证脚本的统一入口
#
#   ./docs/verify/scripts/run.sh <feature> [证据输出目录]
#
# 做三件事：
#   1. 把 lib.js 与 <feature>.js 拼成一个模块（ego 的 nodejs 只吃 -e/stdin，没有文件参数）；
#   2. 替换脚本里的 __VERIFY_ROOT__ / __VERIFY_OUT__ / __VERIFY_URL__ 占位符
#      （ego 的 cwd 是 /，且不继承 shell 环境变量，脚本里拿不到相对路径）；
#   3. 交给 ego-browser 执行，退出码由脚本自己的 finish() 决定：0=PASS，1=FAIL。
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
FEATURE=${1:?用法: ./docs/verify/scripts/run.sh <feature> [证据输出目录]}
ROOT=$(CDPATH= cd -- "$DIR/../../.." && pwd)
OUT=${2:-"$ROOT/../../scratch/tasks/$(date +%Y-%m-%d)-manual-verify/verify"}
URL=${VERIFY_URL:-http://127.0.0.1:3080}

SCRIPT="$DIR/$FEATURE.js"
[ -f "$SCRIPT" ] || { echo "FAIL run: 找不到脚本 $SCRIPT"; exit 1; }
mkdir -p "$OUT"

COMMIT=$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)
if [ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null | head -c1)" ]; then
  COMMIT="$COMMIT-dirty"
fi

SAFE_URL=$(printf '%s' "$URL" | sed -e 's/token=[^&]*/token=<REDACTED>/g')
echo "RUN $FEATURE -> $SAFE_URL (证据: $OUT, commit=$COMMIT)"
sed -e "s|__VERIFY_ROOT__|$ROOT|g" \
    -e "s|__VERIFY_OUT__|$OUT|g" \
    -e "s|__VERIFY_URL__|$URL|g" \
    -e "s|__VERIFY_COMMIT__|$COMMIT|g" \
    "$DIR/lib.js" "$SCRIPT" | ego-browser nodejs
