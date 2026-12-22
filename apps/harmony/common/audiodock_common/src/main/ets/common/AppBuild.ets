import { DEBUG as MODULE_DEBUG } from 'BuildProfile';

/**
 * 全局 debug 开关（全端唯一入口）。
 *
 * 值来自 hvigor 构建模式，不需要手写：
 *   -p buildMode=debug   → APP_DEBUG = true
 *   -p buildMode=release → APP_DEBUG = false
 *
 * 为什么放在 audiodock_common：每个模块目录下都有一份 hvigor 自动生成的
 * BuildProfile.ets（构建时会被改写，属于构建产物），各自 import 会得到
 * "每模块一份"的分散状态。这里统一派生一次，其它模块一律 import 本文件，
 * 不要直接 import 'BuildProfile'。
 *
 * 配套：`bash scripts/harmony-build.sh release|debug` 一条命令切 debug + 签名 + 构建模式。
 */
export const APP_DEBUG: boolean = MODULE_DEBUG;

/** release 包恒为 true（写 if (!APP_RELEASE) 这类分支时更直观）。 */
export const APP_RELEASE: boolean = !MODULE_DEBUG;