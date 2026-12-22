#!/usr/bin/env bash
#
# scripts/harmony-cleanup.sh
#
# 还原 hvigor `assembleHap` / `assembleApp` 的副作用。
#
# 现象：每次跑 `hvigorw ... assembleHap` 之后：
#   1. apps/harmony/build-profile.json5 的 compatibleSdkVersion 被降为 "6.0.0(20)"
#   2. 各子模块目录的 BuildProfile.ets 被改写成当前构建模式（debug/release）
#   3. 偶尔产生 _tmp_* 空文件
#
# 现在 BuildProfile.ets 属于构建产物（已 gitignore），不用再管；
# build-profile.json5 也改成定点还原 SDK 版本字段，不会连带冲掉刚换好的签名。
#
# 用法：bash scripts/harmony-cleanup.sh

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HELPER="${REPO_ROOT}/scripts/harmony/build-config.mjs"
cd "${REPO_ROOT}" || exit 1

echo "[harmony-cleanup] 还原 hvigor 构建副作用..."

# 1. 定点还原被降级的 SDK 版本字段（用 HEAD 版本作为基准，签名配置保持不变）
SNAPSHOT="$(mktemp -t harmony-cleanup-head)"
if git show HEAD:apps/harmony/build-profile.json5 > "${SNAPSHOT}" 2>/dev/null; then
  node "${HELPER}" restore-sdk "${SNAPSHOT}" >/dev/null 2>&1 \
    || echo "[harmony-cleanup] ⚠️ SDK 版本字段还原失败（工作区文件可能已被手工改动）"
else
  echo "[harmony-cleanup] ⚠️ 读不到 HEAD 版 build-profile.json5，跳过 SDK 还原"
fi
rm -f "${SNAPSHOT}"

# 2. 清理 _tmp_* 临时文件
find apps/harmony -name "_tmp_*" -type f -delete 2>/dev/null
true

# 3. 报告剩余改动（app.debug / signingConfig 是本次打包有意为之，不算异常）
remaining=$(git status --short apps/harmony/ 2>/dev/null | grep -vE "AppScope/app.json5|build-profile.json5" | wc -l | tr -d ' ')
if [ "${remaining}" != "0" ]; then
  echo "[harmony-cleanup] ⚠️ harmony 目录还有其它改动："
  git status --short apps/harmony/ | grep -vE "AppScope/app.json5|build-profile.json5"
fi

echo "[harmony-cleanup] ✅ 副作用已还原（app.debug / signingConfig 保留为本次打包的目标状态）"