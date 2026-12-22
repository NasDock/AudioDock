#!/usr/bin/env bash
#
# scripts/harmony-build.sh
#
# 一条命令切换 harmony 端的「debug 模式 + 打包签名」并出包。
#
# 用法:
#   bash scripts/harmony-build.sh release            # 正式包：app.debug=false + release 签名 + buildMode=release（出 hap + 签名 .app）
#   bash scripts/harmony-build.sh debug              # 调试包：app.debug=true  + debug 签名   + buildMode=debug（只出 hap）
#   bash scripts/harmony-build.sh release --no-app   # 只要 hap，不要 .app
#   bash scripts/harmony-build.sh release --product=default
#
# 全局 debug 开关：APP_DEBUG（apps/harmony/common/audiodock_common/src/main/ets/common/AppBuild.ets），
# 值由 buildMode 决定。这里换一次模式，代码常量 / app.json5 / 签名三处同时对齐，
# 不用再去逐个改各模块目录下的 BuildProfile.ets，也不用靠"提交前注释调试代码"。

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HM_DIR="${REPO_ROOT}/apps/harmony"
HELPER="${REPO_ROOT}/scripts/harmony/build-config.mjs"
DEVECO_DIR="${DEVECO_DIR:-/Applications/DevEco-Studio.app}"
HVIGORW="${DEVECO_DIR}/Contents/tools/hvigor/bin/hvigorw"
SDK_DIR="${DEVECO_DIR}/Contents/sdk"

MODE=""
MAKE_APP=1
PRODUCT="default"

if [ "$#" -gt 0 ]; then
  case "$1" in
    release|debug)
      MODE="$1"
      shift
      ;;
  esac
fi

for arg in "$@"; do
  case "$arg" in
    --no-app) MAKE_APP=0 ;;
    --product=*) PRODUCT="${arg#--product=}" ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

if [ -z "${MODE}" ]; then
  echo "用法: bash scripts/harmony-build.sh <release|debug> [--no-app] [--product=NAME]" >&2
  exit 2
fi

case "${MODE}" in
  release)
    DEBUG_FLAG="false"
    SIGNING="release"
    BUILD_MODE="release"
    ;;
  debug)
    DEBUG_FLAG="true"
    SIGNING="default"
    BUILD_MODE="debug"
    ;;
esac

if [ ! -f "${HVIGORW}" ]; then
  echo "找不到 hvigorw: ${HVIGORW}（可用 DEVECO_DIR=/path/to/DevEco-Studio.app 指定）" >&2
  exit 1
fi
if [ ! -d "${SDK_DIR}" ]; then
  echo "找不到 SDK: ${SDK_DIR}" >&2
  exit 1
fi

SNAPSHOT="$(mktemp -t harmony-build-snapshot)"
cp "${HM_DIR}/build-profile.json5" "${SNAPSHOT}"
trap 'rm -f "${SNAPSHOT}"' EXIT

echo "[harmony-build] mode=${MODE} buildMode=${BUILD_MODE} signing=${SIGNING} app.debug=${DEBUG_FLAG} product=${PRODUCT}"

# 1) app.json5 的 app.debug —— 决定打出来的 HAP 是否可调试（module.json 的 debug 字段）
node "${HELPER}" app-debug "${DEBUG_FLAG}" || exit 1

# 2) 打包签名 —— 只改目标 product 的 signingConfig，其它 product 不动
node "${HELPER}" signing "${PRODUCT}" "${SIGNING}" || exit 1

cd "${HM_DIR}" || exit 1

# 3) 模块产物（hap）
env -u NODE_OPTIONS DEVECO_SDK_HOME="${SDK_DIR}" \
  "${HVIGORW}" --mode module -p product="${PRODUCT}" -p buildMode="${BUILD_MODE}" assembleHap --no-daemon
MODULE_RC=$?

if [ "${MODULE_RC}" -eq 0 ] && [ "${MAKE_APP}" -eq 1 ]; then
  # 4) 应用产物（签名 .app）。必须 project 模式，且与上面的 module 模式分开跑。
  env -u NODE_OPTIONS DEVECO_SDK_HOME="${SDK_DIR}" \
    "${HVIGORW}" --mode project -p product="${PRODUCT}" -p buildMode="${BUILD_MODE}" assembleApp --no-daemon
  APP_RC=$?
else
  APP_RC=0
fi

# 5) 还原 hvigor 对 build-profile.json5 的 SDK 降级副作用（保留刚换好的签名）
node "${HELPER}" restore-sdk "${SNAPSHOT}"
bash "${REPO_ROOT}/scripts/harmony-cleanup.sh"

if [ "${MODULE_RC}" -ne 0 ]; then
  echo "[harmony-build] ❌ assembleHap 失败（exit ${MODULE_RC}）" >&2
  exit "${MODULE_RC}"
fi
if [ "${APP_RC}" -ne 0 ]; then
  echo "[harmony-build] ❌ assembleApp 失败（exit ${APP_RC}）" >&2
  exit "${APP_RC}"
fi

echo "[harmony-build] ✅ 构建完成（mode=${MODE}）"
echo "[harmony-build] 产物: apps/harmony/products/entry/build/outputs/"