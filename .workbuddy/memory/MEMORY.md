# AudioDock 项目长期记忆

> 精简版。细节查 `docs/` 与每日日志。

## 播放器封面样式（playerSkin，2026-12-11 扩为六种）
- `CoverStyle = square | vinyl | cd | cassette | polaroid | ambient`（默认/黑胶/CD 镭射/卡带/拍立得/沉浸光晕），四端 + VIP 主题插件 schema enum 必须同步。
- 落点：desktop `store/playerSkin.ts` + `config/uiPluginSchema.ts` + Player/index.tsx（CSS 变量 `--ad-detail-cover-style` 驱动）+ index.module.less + SkinSettings；mobile `store/playerSkin.ts` + `config/playerThemeSchema.ts` + components/CoverStyles.tsx（新）+ PlayerMoreModal + app/player.tsx；hm `theme/playerSkinStore.ets` + playerThemeSchema.ets + components/CoverStyles.ets（新）+ PlayerPage.ets；mini `src/store/playerSkin.ts`（新）+ pages/player + index.scss（mini 此前无皮肤系统）。
- 优先级：VIP 主题插件 coverStyle > 本地皮肤 store；mobile/hm 判定插件任意合法值优先（不能只判断 vinyl，否则吞掉新样式）。
- i18n：样式名在 common 包 `player` 与 `playerMore` 两个命名空间都要加（desktop 用前者，mobile/hm/mini 用后者），harmony 两份 locale 的 playerMore 段同步。
- 坑：desktop LazyImage inline width/height 覆盖 less 尺寸（卡带标签 196×84/CD 112/vinyl 130/其余 220）；hm AppIconName 白名单收紧，无 albums-outline/image-outline/sparkles-outline（用 music-note/grid-outline/headphones）；hm CoverStyles.ets 须 import CoverImage。
- ambient 真实节拍（2026-12-13 第一阶段）：desktop `services/audioAnalyser.ts`（AnalyserNode，`createMediaElementSource` 不可逆+跨源无 CORS 整路静音 → `<audio key={cors|plain}>` 按 `isCorsSafePlaybackUri` 换元素；回环两个 Rust 服务早已自带 ACAO:*）；mobile Android `modules/audio-visualizer`（Visualizer session 0 轮询 `getFft()`、原生对数分组，无 `dataCaptureMode` 属性）+ `services/audioVisualizer.ts`（RECORD_AUDIO 懒请求、连续 120 帧全零判 OEM 静默回退）。两端采样失败一律回退合成 barEnergy。iOS/hm 待服务端预分析（ffmpeg 能量包络），mini 不做。
- **ambient 三段绑定（2026-12-14 desktop 已改，其他端待同步）**：封面←人声、环形短线分左右两组←左右声道（左右相同→镜像对称；单声道→只有一边跳）。desktop `RealtimeRhythm` 字段由 `{bars,beat}` 改为 `{left,right,vocal,stereo}`；音频图 `src→destination` 直出 + `src→ChannelSplitter(2)→analyserL/R`（**先连 destination 再建分析链**，失败不变哑）；**慢速 AGC**（TAU 1.6s/TARGET 0.34）取代峰值归一（峰值归一会把持续有声的音乐整体钉在满格）再乘静态轮廓 SHAPE_MIN 0.55 避免整圈同步齐跳；人声=300–3400Hz 以 1.2kHz 为中心对数高斯 + 独立 AGC。`CoverStyles.tsx` 用 `ringSlot(i,total,bandCount)`：半步错位让中轴不落元素、镜像对共享同一频段 → 左右严格镜像。**真实频谱下不可再叠 `energyWithBeatFloor`**（公共底噪会破坏「各跟各声道」）。实测：mono 右路全 0、dual_same L/R 差 0.001、stereo 差 0.29，28/28 段全动。详见 `2026-12-14.md`。
- hvigorw 无全局命令，用 `/Applications/DevEco-Studio.app/Contents/tools/hvigor/bin/hvigorw` + `DEVECO_SDK_HOME=/Applications/DevEco-Studio.app/Contents/sdk` + `env -u NODE_OPTIONS`；构建后跑 `bash scripts/harmony-cleanup.sh`。

## 绿联音乐（UGOS Pro com.ugreen.music，2026-11-27 packages+desktop 接入）
- 网关 `/ugreen/v1`，信封 code=200 成功；**CORS 全开放**，鉴权是 query `?token=`（api_token），媒体 `get_file?file_path=` 自带凭据+Range → **无 transport/媒体代理**（比飞牛简单得多）。
- 登录：`verify/check` 响应头 `X-Rsa-Token`（公钥，每次轮换）→ RSA PKCS#1 v1.5 加密密码（adapter/ugreen/rsa.ts 纯 BigInt 实现）→ `verify/login` 得 token。
- **RSA 坑（2026-11-29 修复）**：X-Rsa-Token 是 base64 的 **PEM 文本**（非 DER），标签 RSA PUBLIC KEY 但内容是 SPKI；须剥 PEM 头再解内层 base64。正确密文 344 字符。服务端「解密失败」与「密码错误」同报 1003——RSA 正确性只能用真密码登录成功来验证（用错误密码验证会误判通过）。
- 坑：AI 搜索 `search/by_type/ai` 只认 sort_type=0；`singer` 详情 page_size 上限 200 且 sort_type 只能 0；`collect/v2`、`songlist/by_id/v2` 禁 sort_type=0；歌单 add/modify 嵌套 `{songlist:{...}}`；歌词 song/info.lyric_url 单曲懒加载；歌手曲目=逐专辑聚合。文档 `docs/ugreen-music-api.md`。
- 无有声书/MV/推荐/注册/搜索历史（端侧 FnosSearchRecordAdapter("ugreen")）；SOURCEMAP 加 `UGreen:"ugreen"`；mobile/harmony 未接线（按飞牛落点表平移）。
- desktop 播放 404（2026-11-29 修）：`trackQuality.ts buildTrackPlaybackUrl` 三方源白名单必须加 `UGreen`（直返 track.path，否则拼成服务端 /track/stream/:id 必 404）。
- Bash cwd 每次调用重置到仓库根 → 删 dist/构建一律绝对路径；father 清 dist 被沙箱 shim 拦截，先手动 rm 再 build；node 冒烟要 `env -u *_PROXY`；BSD grep 不支持 `{n,m}`。

## 仓库与协作约定
- 远程 `git@github.com:NasDock/AudioDock.git`，分支 `feat/test`；`.workbuddy/memory/` 日志随代码提交。
- bash `grep` 静默无输出 → 一律用 Grep 工具；`eslint .` 多目录撞 EPIPE，分目录跑。
- @soundx/services 与 @soundx/ws 入口指 `dist`，改 `src/` 后必须各自 `pnpm build`。
- 用户偏好：代码先于 UI（新接口先落 service/model 类型）；soft-disable 用注释；报告用表格、简洁中文。
- 本地 API 验证：3000 端口用户常驻 `node dist/main`（CWD=services/api 才能加载 .env 的 JWT_SECRET，否则全部 401）；测试用 `PORT=3001` 起临时实例，JWT_SECRET 在 `services/api/.env`，dev.db 在 `packages/db/prisma/`。

## API 鉴权（含 access token，2026-11-18）
- 全局 `JwtAuthGuard`（APP_GUARD）：`@Public()` 放行 → `x-access-token` 头走令牌校验 → 否则 passport JWT（`Authorization: Bearer`）。
- access token：库只存 SHA-256 hash+前缀，明文仅创建时返回一次；屏蔽前缀 `/user` `/auth` `/admin` `/access-tokens` `/scan-login`（命中 403）；无效/停用 401。
- `/auth/check` 是 **@Public 智能探针**（2026-11-18 改）：无凭证→200（登录前连通性探测）；带 JWT/access token 则校验，失效→body 401（desktop Header / mobile _layout 仅靠这个 401 自动登出，不能删）。desktop 登录页 `tryAddress` 把 401 视为可达（防过期 token 死锁）。
- HttpExceptionFilter 把所有异常包成 HTTP 200 + body code，客户端永远看 body code 不看 HTTP status（desktop 拦截器里 status===401 的分支是死代码）。
- services/api 无全局前缀；`/api/*` 是 nginx（9958）/vite dev 代理 rewrite 掉的前缀。

## 飞牛音乐（fnOS trim.music）
- 网关 `/music/api/v1`，信封 `{code,msg,data}`；登录 `POST /user/password-login`（密码 SHA-256 hex、deviceId 32 位 hex）；会话 `Authorization: <userToken>`（无 Bearer）。
- 媒体接口只认 Authorization 头；FN Connect 中继（`*.fnos.net`/`*.5ddd.com`）必须 `Cookie: mode=relay`（适配器 `buildHeaders()` 自带）。RN 的 `URL` 是存根 → 纯字符串解析；RN 设 Cookie 头必须 `credentials:'omit'`。
- 飞牛强制 MUSIC、不能注册、无搜索历史；列表无 lyrics，`GET /lyric/list?trackGUID=` 懒加载。文档 `docs/fnos-music-api.md`。
- 各端媒体：desktop web→`/__fnos` 代理；Tauri→`src-tauri/src/fnos_media.rs` 回环；mobile→组件带 headers；hm→落盘/AVPlayer 带 headers；mini 暂不接入（无 header 能力）。
- `useFnosAdapter` 改名导入 `as activateFnosAdapter` 规避 hooks 误报。

## deviceId / 设备与流转
- `computeDeviceId`（`packages/ws/src/deviceId.ts`）= md5(clientType␟osName␟osVersion␟brand␟manufacturer␟model␟deviceName) 前 12 位 + 端前缀，五端同步；禁随机 ID。持久化 key `audiodock_device_id`（mobile 带 `@`）。
- 多端必须连同一服务端（同一 dev.db）。vite dev 必须代理 `/socket.io`（ws:true），target 用 `127.0.0.1`；socket.io-client 把 path 当 namespace → `normalizeSocketUrl()` 剥路径；按 url|token|userId|deviceId signature 判断重连。
- mobile socket 用 HTTP `getBaseURL()`，AppState 回前台重连；`setDeviceOffline` name 兜底带 platform。
- 目标离线服务端暂存流转 10min 补投；端侧兜底 REST `POST /user/devices/transfer`；ack 三态不重发。生效顺序：ws build → api 重启 → vite 重启 → 各端重连。

## harmony（ArkTS）
- **debug 全局化（2026-12-23）**：全局开关 `APP_DEBUG` / `APP_RELEASE` 唯一入口在 `common/audiodock_common/src/main/ets/common/AppBuild.ets`（`import { DEBUG } from 'BuildProfile'` 派生，值随 `-p buildMode=debug|release` 自动变）；其它模块一律 import 它，禁止直接 `import 'BuildProfile'`。模块目录下的 `BuildProfile.ets` 是 hvigor 构建产物，已 gitignore + 移出索引，不用再手工维护/还原。
- 打包入口统一为 `bash scripts/harmony-build.sh release|debug`：自动对齐 `AppScope/app.json5` 的 `app.debug`、`build-profile.json5` 的 `products[].signingConfig`（release→release 签名 / debug→default 签名）与 `buildMode`，release 出 hap + 签名 .app（module 模式 assembleHap + project 模式 assembleApp 分开跑）。配置改写走 `scripts/harmony/build-config.mjs`（app-debug / signing / restore-sdk），只动目标字段，不会像旧的 `git checkout --` 那样把刚换好的签名冲掉。
- `scripts/harmony-cleanup.sh` 改为定点还原 hvigor 降级的 compatibleSdkVersion/targetSdkVersion（不再 git checkout 整份，也不再管 BuildProfile.ets）。
- EntryAbility 的 `dumpSelfBundleInfo()`（接口落点探测）改用 `if (APP_DEBUG)` 守卫，正式包自动跳过，不用再"提交前手动注释"。
- 构建：`DEVECO_SDK_HOME=<DevEco>/Contents/sdk`，`env -u NODE_OPTIONS`，`cd apps/harmony && hvigorw --mode module -p product=default -p module=entry@default assembleHap --no-daemon`；构建后跑 `scripts/harmony-cleanup.sh`。
- 禁对象 spread/`as const`/indexed access；FontWeight 六种；@Builder 无 const/if；8 位 hex=`#AARRGGBB`；悬浮用 Stack 兄弟层 + hitTestBehavior(None)。
- LRCParser.time 是**毫秒**（mobile 是秒）。小部件 preferences `audiodock_kv` 用 getFresh/getJSONFresh；卡片只认 data: URI，>80KB 封面压缩；播控必须 call 事件。
- VIP：EntryAbility 恢复 `plus_token`→`setPlusAuthToken`；判定 `plusApi.getMe → vipTier !== 'NONE'`。AVSession 首次真播放才 activate。

## desktop
- 严禁模块顶层调 hook；backdrop-filter 毁 position:fixed；外链一律 `tauriOpenExternal`。
- 版本更新走 `GET /download/latest?product=audiodock`；MinIO 预签名 5 分钟，点下载时重拉。
- Tauri/Windows：创建新 webview 窗口的 command 必须 async（同步死锁白屏）；任务栏缩略图 `src-tauri/src/taskbar_thumb.rs`。

## mobile 播放状态（2026-11-08）
- AsyncStorage 6MB 上限 → savePlaybackState 瘦身（剥 lyrics/嵌套数组）+ 队列窗口 ±50，否则写入失败、冷启动 mini 播放器不展示。
- 恢复路径绝不出声：`suppressAutoResumeRef` 初始 true，仅 playTrack/playTrackList/resume 清除；contentMode 竞态要 `modeLoaded` 闸门。
- CarPlay：react-native-carplay@2.4.1-beta.0 裸 RN 集成；JS `src/services/carplay.ts` + `carplayBridge.ts`；双 SceneDelegate，新文件手工注入 pbxproj 四处。

## 跨端
- 横屏封面轮播（hm+mobile）：横屏 && 高<500 && queue>1；锚点 1:2:3；effPos = idx − posAnim；**堆叠靠渲染顺序不靠 zIndex**；窗口 ±3；封面 ≤300 档。
- 四端缓冲进度条：Slider 底轨透明 + 下叠自绘层。
- 版本更新弹窗：`classifyRelease(body, platform)`（conventional commit scope 过滤），三端别名表同步。
- 歌词手动滚动（2026-11-14 四端统一）：拖动接管→中心行时间戳+播放键→点击 seek 恢复→2s 未操作**显式**回弹。mobile `LyricsScrollArea.tsx`（半屏留白放行容器自身，不能放 contentContainerStyle）；desktop `Player/Lyrics.tsx`（autoScrollingRef+scrollend）；mini `pages/player/index.tsx`（scrollIntoView 先清空再设回、无 onLayout 用 createSelectorQuery）；hm `PlayerPage.ets`（onScrollIndex center 需 ref 屏蔽、轻点≠拖动：Down 只记起点 Move 超阈值才接管）。
- mini→全屏封面/主题色预热（2026-11-16）：mobile `PlayerProvider`+`playerVisualPrefetch.ts`；hm `PlayerStore.notify()`+`coverCache.ets`（ArkUI Image 与 http 不共享缓存须落盘）；预热失败即清缓存；预取与渲染 URL 必须同一构造函数。desktop 天然无问题（Player 常驻 Routes 外）。
- mini 会员支付：plusWechatMpSession→openid；下单 clientType:'miniprogram'+openId；返回 wechatPay 喂 Taro.requestPayment。
- services/mi 小爱音箱：sqlite3 走 asyncio.to_thread；唤醒词 DB 优先；API 前缀 /api；docker 挂 auth.json/.mi.token/data/。登录凭证存 SQLite `kv_store`（key=`mi_auth_data`，读库优先、auth.json 仅兜底迁移+备份），miservice 刷新后的 token 也会回写库 → 重新部署免扫码。
- CI：Android job 不用 android-actions/setup-android@v3，ubuntu-latest 自带 SDK。
