# Changelog

## v1.13.20

- 新增全局自动审批总开关（设置 → 总览）：打开后审批弹出自动点「总是允许」，不再手动点。

All notable changes to **BotArk** (formerly BotHub) are documented in this file.

## [Unreleased]

## [1.13.35] - 2027-01-02

### Changed
- **REST 额度按账号缓存**：`GET /api/v1/accounts/{id}/quota` 与 `/quota` 60 秒内回缓存，过期立刻回上次读数（`stale: true`）并在后台刷新（同账号单飞），刷新失败不覆盖好读数；没缓存才现查；`?fresh=1` 强制现查；响应带 `cachedAt`。hxoa 云 Agent 插件与 HX-AIOA 网关查额度不再大批超时 (#125)。

## [1.13.34] - 2027-01-02

### Added
- **Agent 经 API 驱动的会话有了标记**：经 REST API（Web 网关或桌面本地 API，含 hxoad 云端插件）建出的项目（`POST /api/v1/accounts/{id}/projects`）和发过消息的会话（`POST /bots/{id}/messages`、`POST /accounts/{id}/projects/{pid}/messages`），主进程记到数据目录 `session-origins.json`（账号 + 会话 id、建项目 / 发消息、密钥 id 与名称、首次 / 最近 API 时间），重启保留，90 天未触达或超过 2000 条按最久未动淘汰；Loai 的 `loai_new_*` 占位别名不记，首条回复建出真实会话后补记。
  - Bot 列表行（展开 / 置顶 / 折叠栏）、聊天头和 Hark 项目页的项目行显示插头图标与「API」标记（强调色 `accent-600`），悬停提示「由 Agent 经 API 驱动（本机令牌 / 密钥名）」。
  - 用户之后在界面里也给该会话发了消息：标记保留，并排显示小人像，提示追加「你也在界面里发过消息」。
  - 新 IPC：`bothub:session-origins:list` / `mark-ui`，变更通过 `bothub:session-origins:changed` 广播（桌面预加载与 Web 桥都接上）。

### Changed
- **「已完成 · 待我处理」收进底部「等待中 (N)」分组，默认折叠**：侧栏顶部的提醒条挪到侧栏底部（折叠栏同样挪到底部），Hark 项目页顶部的「已完成 · 待处理」区挪到项目列表之后；两处共用一个展开开关，随工作区设置持久化（`waitingGroupExpanded`，默认折叠）。项目页搜索同时过滤「等待中」分组；全部项目都在「等待中」时主列表提示去下方查看。
- Bot 行上的「待我处理」计数徽标改为中性配色（不再用醒目的提醒色）。

### Validation
- 新增 `sessionOriginStore.test.ts`、`restApiSessionOrigin.test.ts`、`sessionOrigins.test.ts`、`harkProjectListGroups.test.ts`；`npm run typecheck` 通过；全量 `vitest` 通过。

## [1.13.33] - 2027-01-02

### Added
- **桌面版本地 REST API**：桌面模式（AppImage，非 `--web`）现在也在 `127.0.0.1:29179` 提供与 Web 网关同一套 `/api/v1/*` REST API（含 `GET /api/v1/events` SSE 事件流），供本机工具（如 hxoad 的 cloud-agent 插件）直接驱动正在运行的桌面 BotArk。只监听回环地址，不提供 Web UI、密码登录和 WebSocket 桥；`Host` 头不是 `127.0.0.1`/`localhost` 的请求一律 421。
  - 认证：首次启动在数据目录生成 `local-api-token`（权限 `0600`，重启保留，删除后重启即轮换），可作 Bearer 使用；同时接受桌面自己 `api-keys.json` 中的 `bk_` 托管密钥和 `BOTARK_API_TOKEN` / `BOTARK_API_TOKEN_FILE`。
  - `BOTARK_DESKTOP_API_PORT` 改端口，`BOTARK_DESKTOP_API=0` 关闭；端口被占用只记日志，不影响桌面启动。
  - 请求复用桌面主窗口的 IPC 处理器（与 Web 网关同一套 `captureIpcHandlers` / 发送转发），桌面界面原有 IPC 不受影响；主进程发给桌面窗口的 Hark 事件同时转发到 REST SSE。桌面模式不接受 `POST /api/v1/workspace/metadata`（分组与 Bot 名由桌面界面维护）。
- `GET /api/v1/health` 新增 `mode`（`web` / `desktop`）；带有效 Bearer 时额外返回 `node`（账号同步角色、本节点 id、`primaryNodeId`、`accountHead`、推拉序号、`groupsRev`、快照时间），方便排查节点间不同步。

### Changed
- IPC 透传（`captureIpcHandlers`、宿主窗口 `webContents.send` 转发）抽到 `src/main/web/ipcCapture.ts`，RestApi 的组装抽到 `restApiHost.ts`，Web 网关与桌面共用，不再各写一份；宿主窗口重建后会重新接管。

### Validation
- 新增 `desktopApi.test.ts`、`desktopApiMain.test.ts`：只绑定 127.0.0.1、外部网卡不可达、Host 校验、端口冲突、令牌文件 `0600` 创建与复用、`BOTARK_DESKTOP_API=0` 不启动、health 的 `mode`/`node`、本地令牌与 `bk_` 密钥鉴权、`GET /workspace`、经桌面窗口 IPC 发送消息、Hark 事件转发到 SSE；`npm run typecheck` 与全量 `vitest` 通过。

## [1.13.32] - 2027-01-01

### Fixed
- **本地分组树丢失后账号被全部塞进「同步」组、VPS 无法自动恢复**：本地 `Local Storage` 丢失/重置后，`accountOps` 回放把数百个账号统一塞入「同步」暂存组，且未等 store hydration 完成即回放，随后 `remoteMetaSync` 还可能把残破分组树推上 VPS。修复：
  1. 回放/对账统一等待 store hydration 完成（未就绪先缓冲）；
  2. 新增 `groupRecovery`：检测到本地处于残破暂存状态时自动从 VPS `mirrorPull` 拉取分组树与各 handle 归属，重建分组树并把账号按原分组归位（保留本地 AIOA 组，不误伤用户名为 `muse` 的分组）；
  3. 单个 add op 找不到远端归属时回落到本地非暂存分组，不再默认建「同步」组；
  4. VPS 分组双向同步覆盖全部平台，并在 `autoSyncToVps` 推送前恢复/拦截残破暂存状态。

### Validation
- 新增 `groupRecovery.test.ts`、`accountOpsApplier.test.ts`；全量 `vitest`、`npm run typecheck` 通过。

## [1.13.31] - 2026-12-30

### Fixed
- **Loai `loai_new_*` 别名重启后丢失, 取不到历史也不在会话列表** (#116, 配套 HX-AIOA#2403): REST 新建 Loai 会话先发占位别名, 第一条消息建出真实会话后映射过去; 映射只在进程内, BotArk 重启 (升级) 后用别名取历史拿不到真实会话、`/accounts/<id>/projects` 不再列出别名、再发消息会另建新会话, 下游回合卡卡死。现在映射落到数据目录 `loai-aliases.json` (最多 1000 个, 30 天没动的丢弃), 重启后恢复; `/projects` 对已知别名始终列一行 (`aliasOf` 指真实会话, 未建出时为 `null`), 本进程不知道状态时不带 `status`, 不伪造 `idle`; 用别名取历史与发消息都走映射, 还没建出会话的别名取历史返回空列表。

### Validation
- 新增 `restApiLoaiAlias.test.ts` 6 例: 重启后 (同一数据目录的新进程) 用别名取历史走映射、别名常驻列表且不带 `status`、重启后用别名发消息进原会话、未建出会话的别名重启后仍列出且历史为空、存储读写 / 过期 / 上限 / 损坏文件; `restApi.test.ts` 别名用例改为新建后即列出。前 4 例改前代码上失败。全量 `vitest` 141 文件、`npm run typecheck` 通过。

## [1.13.30] - 2026-12-30

### Fixed
- **Loai 回合没有终态, 会话一直被当成在忙或被当成空闲** (#113, 配套 HX-AIOA#2403): REST 发给 Loai 的消息 (`sendLoaiMessage`) 回调 `message.completed` 一律带 `final: false`, 下游永远等不到这一回合落定; `/accounts/<id>/projects` 对 Loai 会话也不带状态。现在 `chat.stream` 回复收齐后投 `status: done` + `final: true`; 出错同样投 `final: true`, 等不到回复 / 连接断开投 `status: interrupted` (回合是否结束不明), 其余投 `status: error` (同 #111 语义)。
- `/accounts/<id>/projects` 对 Loai 会话报 `status`: 本进程有在途发送时为 `working` (含 `loai_new_*` 占位别名, 补一行带 `aliasOf` 指向真实会话, 未建出时为 `null`), 发送结束且回复收齐后为 `idle`; 出错、或不是本进程发起的会话不知道是否空闲, 不带 `status`, 不伪造 `idle`。

### Validation
- `restApi.test.ts` 新增 5 例: 在途 `working` → 收齐 `idle` + `final: true`、`loai_new_` 别名 `working` → 映射到新会话 `idle`、同会话两条在途时第一条完不报空闲、等不到回复投 `interrupted` + `final` 且不报 `idle`、出错投 `error` + `final` 并撤掉 `working`; 改前代码上全部失败。全量 `vitest` 135 文件 935 项、`npm run typecheck` 通过。

## [1.13.29] - 2026-12-30

### Fixed
- **过渡回复后回合被误报结束 (`done` + `final: true`)** (#110, 配套 HX-AIOA#2403): Hark 先回「好的, 我看看工作区」这类过渡消息、会话仍在 `working` 时, REST 回调跟随 (`followReplies`) 只查一次 `conversationStatus`, 状态表瞬时缺 key 就投 final, 游标丢失 / 连续轮询出错也伪装成正常 `done` 落定, 下游误判空闲重复派单。现在: `pollReply` 返回会话级 `working` (同步状态机 `isWorking()`), 跟随期间它为真就不落定; 空闲须连续两次确认且过 15 秒宽限; 轮询出错按指数退避重试, 持续 10 分钟才以 `status: interrupted` 投 final; 游标暂时认不出先重同步, 连续 3 次才以 `interrupted` 结束, 都不再报 `done`。
- `pollReply` 广播的 `stream` 不再把未写完的消息写死 `done: true`, 并带上会话级 `working`。
- 同步流断开 (`sync_stale`) 不再把 `busy` 强置为 `false`, 保留上次已知状态; 断流后的重连节奏改为 5s / 15s / 30s 起翻倍 (原首次即 30s)。
- Web 网关 WebSocket 增加服务端 ping/pong 保活 (25s, 漏一次 pong 即剔除半开连接); 浏览器端 Web bridge 每 20s 应用层 ping, 50s 无任何帧视为半开并立即重连, 重连 1.5s 起指数退避到 30s, 网络恢复 (`online`) 时立即重连。

### Validation
- `restApiFollow.test.ts` 新增: 过渡文本 + `working` 持续不落定、状态表瞬时缺 key 不落定、持续轮询出错投 `interrupted`、单次出错恢复后继续跟随、游标持续丢失投 `interrupted`; 新增 `wsHeartbeat.test.ts`、`wsLiveness.test.ts`, `harkActivityMonitor.test.ts` 覆盖重连节奏; 全量 `vitest` 135 文件 930 项、`npm run typecheck` 通过。

## [1.13.28] - 2026-12-29

### Fixed
- **Muse 账号状态不写回 workspace snapshot**: REST `POST /api/v1/accounts/<id>/connect` 调 `ensure` 后已登录，但账号列表仍显示 offline。原因：Muse 会话状态只作为 IPC 事件发给浏览器 renderer，主进程的 snapshot 依赖浏览器 `pushSnapshot` 回写；Web/VPS 上没有持有旧状态的页面时 snapshot 永远不变。现在主进程在 Muse `status`/`login` 事件和 REST connect 返回后直接把权威状态 patch 进 snapshot 并持久化，同时用主进程状态覆盖浏览器旧快照中的 `meta-muse` 账号状态，避免过期状态回写覆盖。

### Validation
- 新增 `museAccountStatus.test.ts` 覆盖 status/phase 映射与 snapshot overlay；`restApi.test.ts` 断言 connect 后写入 live status；全量 `vitest` 133 文件 918 项、`npm run typecheck` 通过。

## [1.13.27] - 2026-12-28

### Fixed
- **Muse 登录态在容器/进程重启后丢失**: Electron 把没有 `expirationDate` 的 cookie 当会话 cookie，SQLite 里 `has_expires=0`，网络服务重启（VPS 容器重建、升级、桌面退出）时 Chromium 会丢弃它。此前注入的 `hatch_sess`/`hatch_gw`/`hatch_vml` 全部没有过期时间，导致 VPS 一重启 primary 的 vault 就变 0、全部 Muse 账号 offline。现在写入 auth cookie 时缺省设置为 30 天持久 cookie（已有且未过期的保留原值），写入后 `flushStore`；`same` 判定也要求已存在 auth cookie 是持久 cookie，保证旧会话 cookie 会被重写。

### Validation
- Electron 隔离实测：无 `expirationDate` 写入后 Cookie 库无行、重启后 `cookies.get` 为空；带 `expirationDate` 写入后 Cookie 库 `has_expires=1`、重启后仍在。

## [1.13.26] - 2026-12-28

### Fixed
- **Muse 登录态共享后 cookie 被清空（重复 hatch_sess 行）**: 同步写入 `hatch_sess` 时 `cookies.remove` 删不掉分区 Cookie 库里 cross-site-ancestor 不同的隐藏旧行，导致 `cookies.get` 仍取到旧失效值、两次 401 后把唯一有效会话也清掉，primary 的 vault 随之变空、全部账号 offline。现在写入/清除会用 `clearStorageData({storages:['cookies']})` 重建 cookie 库并回写非 auth cookie，保证分区内 auth cookie 集合精确为新值；会话管理器清除被拒 cookie 也走同一路径。

### Validation
- `museVault.test.ts` 增加清除 auth cookie 保留其他 cookie、重启后同值重写仍会清理、重复调用不留重复行等用例；`museSessionAuth.test.ts` 覆盖清除路径；全量 `vitest` 132 文件 914 项通过，`npm run typecheck` 通过。

## [1.13.24] - 2026-12-27

### Fixed
- 账号凭证导入不再静默覆盖: 导入文件里的 accountId 与本机已有账号相同 (或文件内重复) 时直接跳过, 不写任何凭证, 原凭证保持不变; 导入结果分开报「新增 / 已存在跳过 (未覆盖原凭证) / 失败」三类数量。更新已有账号凭证不走导入, 本版不提供覆盖路径。(HX-AIOA 议题 #29482)

### Validation
- `accountExport.test.ts`: 同 accountId 导入后原凭证不变、导入函数未被调用、计入已存在; 文件内重复 id 只导入第一条, 失败单独计数。

## [1.13.25] - 2026-12-28

### Added
- **Muse 登录态全局共享（以 VPS/primary 为唯一权威源）**: account-ops 同步协议新增 `vault` 快照，primary 每次长轮询都附带其当前有效 Muse 账号的 `hatch_sess`/`hatch_gw`/`hatch_vml` cookie；replica 收到即写入对应账号分区并热重验会话，无需重启、不依赖新增 op、不触碰其他账号。replica 禁止本地 Muse 登录，避免顶掉 primary 会话。

### Fixed
- **Muse 假在线与已失效会话未识别**: 登录态校验改为带浏览器请求头请求 `/api/auth/check`，401/403 需两次确认才标记 signed-out；signed-out 状态在刷新时保持、不会回弹；native gateway 收到 401 标记会话失效。
- **Muse native 网关协议对齐**: 请求补全浏览器 UA/Client Hints/Sec-Fetch 头、payload envelope 与重试/自愈，`session.start` 正确解析 session id。

### Validation
- 新增 `museVault.test.ts`、`accountSyncVault.test.ts`、`museSessionAuth.test.ts`、`gatewaySelfHeal.test.ts`；accountLog/muse/muse-native/restApi 回归 112 项通过，node typecheck 通过。

## [1.13.23] - 2026-12-27

### Added
- 账号凭证导出/导入: 账号右键导出单个账号凭证, 分组标题右键导出全组账号凭证, JSON 文件 (0600) 含各平台与现有导入路径兼容的凭证 payload, 导出前敏感凭证确认; 分组菜单可导入导出文件回客户端并建 Bot。
- 聊天记录 API 与 7 天缓存: `GET /api/v1/chat-log?from=&to=&accountId=&limit=&cursor=` 按时间范围/账号/分页取所有账号聊天记录 (现有 bearer 鉴权), 本地 JSONL 缓存收到即存、过期清理, 启动与每小时补拉 Hark/Loai 近 7 天历史; 另有 `/chat-log/stats` 与 `POST /chat-log/backfill`。

### Fixed
- 代理扫描/分配/测试按平台探测: muse 走 mmai.ai 专属探测, 不再借 Hark/通用探测判可用; 池扫描双端点都通才算可用。

## [1.13.22] - 2026-12-27

### Changed
- **有活的 SSE 时跳过 webhook 回调**: 某账号的页面开着 (有连上 2 秒以上且仍可写的 `/api/v1/events` 流, 后台标签页也算), 网关不再为该账号投递 `message.completed` / `run.started` / `run.failed`, 页面已从 SSE 拿到同一事件。跳过的投递记为 `skipped_live`, `GET /api/v1/webhooks` 返回 `skippedLive` 计数与 `skipWhenLive`; 事件流可用 `?accounts=a,b` 收窄覆盖的账号 (默认全部)。`BOTARK_WEBHOOK_SKIP_WHEN_LIVE=0` 关闭 (默认开)。页面开着时 HX-AIOA 的 CF 回调入口每条回复约 2 次 -> 0。(HengXin666/HX-AIOA#1737)

### Validation
- `webhook.test.ts`: 活账号的三种事件都跳过、别的账号照投、关开关后全投、环境变量默认开; `restApiWebhook.test.ts`: 真 SSE 流 2 秒宽限内不算活, 之后 A 跳过 B 投递, 断开后 A 又投递; `src/main/web` 88 条全过, typecheck 过。

## [1.13.21] - 2026-12-26

### Fixed
- **REST `GET /api/v1/quota` 不再被一个挂住的账号拖到 30 秒**: 整份额度并发查全部账号, 原来等最慢的一个 (Hark 单请求 30 秒超时), 697 个账号时每次 29.8 秒才回, 过了 HX-AIOA 30 秒的取数上限, 人员池大片额度未知。现在每个账号最多等 5 秒, 慢的回 `quota_timeout`, 其余按时返回。(HengXin666/HX-AIOA#1810)

### Validation
- 新增 `restApiQuotaList.test.ts`: 改前请求挂住超时失败, 改后 0.2 秒限时内返回, 慢账号标 quota_timeout; restApi 相关 34 条过; typecheck:node 过。

## [1.13.19] - 2026-12-26

### Fixed
- **Loai 新建会话改占位 id**: `session.start` 原生与 hook 两条路都被上游拒绝/挂起, REST 新建项目因此 500。Loai 新会话本就由第一条消息创建, 现在新建返回 `loai_new_*` 占位 id, 发送时不带 session_id, 回复的真实 session_id 映射回占位 id, 后续发送/历史走真实会话。HX-AIOA 接入 Loai 因此可达。(#97)

### Validation
- CI 运行 test / typecheck / build; VPS 实测新建加发送。

## [1.13.18] - 2026-12-26

### Fixed
- **Loai 会话操作原生通道被拒时回落页面 hook**: `session.start` 等原生请求被上游 400 拒绝时不再直接 500, 改走页面 hook 的官方形状; 会话列表/新建/变更/历史统一回落。(#97)

### Validation
- CI 运行 test / typecheck / build; VPS 实测新建会话与发送。

## [1.13.17] - 2026-12-26

### Fixed
- **Loai 新建会话 500**: 原生网关方法表 `session.*` 路径少了 `/api` 前缀, `session.start` 被上游 400 拒绝, REST 新建项目因此 500, HX-AIOA 接入 Loai 卡在新建对话。已补齐 archive/delete/pin/rename/start/unarchive/unpin 的 `/api/session/*` 路径。(#97)

### Validation
- CI 运行 test / typecheck / build; VPS 实测新建会话与发送。

## [1.13.16] - 2026-12-26

### Added
- **REST 会话接口支持 Loai**: `GET /accounts/:id/projects` 返回 Loai 会话列表 (归一化为 projects 形状, 归档过滤, 最近更新在前), `POST /accounts/:id/projects` 新建 Loai 会话, `GET /accounts/:id/projects/:sessionId/messages` 返回 Loai 会话历史, `DELETE` 删除会话, `POST /accounts/:id/watch` 对 Loai 返回 watching。不再 501, HX-AIOA 接入 Loai Bot 可取会话列表。(#95)

### Validation
- `restApi.test.ts` 新增 Loai 会话列表与历史用例; CI 运行 test / typecheck / build。

## [1.13.15] - 2026-12-26

### Added
- **REST 发送接口支持 Loai**: `POST /api/v1/bots/:botId/messages` 对 meta-loai 账号不再返回 501, 改走 Loai `chat.stream` (先 ensure 会话, 未登录返回 409 `loai_signed_out`)。返回契约与 Hark 一致 (`accepted` + `messageId` + `projectId`/`sessionId`), 回复经 SSE 与 webhook complete 送达 (`replyTo` 为发送的 messageId); 图片 media 转 Loai image item。HX-AIOA 经云网关调度 Loai Bot 因此可达。(#93)

### Validation
- `restApi.test.ts` 新增 Loai 发送用例; CI 运行 test / typecheck / build。

## [1.13.14] - 2026-12-26

### Fixed
- **VPS 上 Loai 账号 cookie 已同步仍显示离线**: Web UI 启动时按批连接全部账号, 单个账号连接挂住会卡死整条队列, 后面的 Loai 账号会话一直建不起来。现在离线 Loai 账号优先连接, 单个账号连接 15 秒超时后队列继续; 新增 REST `POST /api/v1/accounts/:accountId/connect`, 可直接触发 Loai 会话 ensure 并返回 signedIn/phase, 不必等 Web UI 队列。(#91)

### Validation
- `restApi.test.ts` 新增连接接口用例, 31 个用例通过; `npm run typecheck` 通过。

## [1.13.13] - 2026-12-26

### Fixed
- **启动恢复逻辑重复执行导致 Pro1/Pro2 被搬空**: `restoreAutoGroupedBots()` 原先只在 `botark:auto-group-restore-v2` 已存在且没有 `无月额度`/`月额度(耗尽)` 分组时提前返回, 一旦额度组出现(例如 `无月额度`/`额度0`)就会在每次启动时重跑, 按历史名单把 Pro1/Pro2 的 bot 搬回 Workspace 并删除额度组. 现在只要恢复标记存在即直接返回, 恢复只执行一次; 新增 `restoreAutoGroupedBots` 用例覆盖额度组出现后不再搬动与重建额度组后的幂等性.

### Validation
- `harkPoolSync.test.ts` 新增两个用例; CI 在本版本运行 `npm test` / typecheck / build.

## [1.13.12] - 2026-12-25

### Added
- **web 模式放行 `BOTARK_API_TOKEN` / `BOTARK_API_TOKEN_FILE` 引导令牌，与已有管理密钥并存（本地直连）** (#87, #86)：此前 web 模式在构造 `RestApi` 时直接丢掉 env 引导令牌，VPS 本机要直连自己的 BotArk 只能停容器往 `api-keys.json` 手工插入密钥哈希再拉起。现在不论是否启用管理密钥都读取引导令牌（显式参数 > `BOTARK_API_TOKEN` > `BOTARK_API_TOKEN_FILE`，至少 16 字符）；认证时管理密钥优先，未命中再常量时间比对引导令牌，身份记为 `env-bootstrap`；被吊销的管理密钥不会回落到引导令牌。未设置这两个变量时行为与之前完全一致。
- `deploy/docker-compose.yml` 透传 `BOTARK_API_TOKEN` / `BOTARK_API_TOKEN_FILE`（默认空）；`.env.example`、`deploy/README.md`、`deploy/API.md` 写明用途与风险：这是管理员级凭证，建议用文件（权限 0600）并只在本机使用。
- 同时并入 1.13.11 的「禁止直连模式开关」（e92309f，此前只在 v1.13.11 tag 上、不在 main），本版本两项都包含。

### Validation
- `restApi.test.ts` 新增用例：web 模式下引导令牌与管理密钥都能认证，错误或已吊销的令牌返回 401。CI 在本 PR 上跑 `npm test` / typecheck / build。

## [1.13.11] - 2026-12-25

### Added
- **禁止直连模式开关（默认开启 = 强制走代理）**: 设置 → 代理池与自动分配 新增「禁止直连模式」开关，默认开启。开启时任何账号都不允许直连本机网络：未单独绑定代理的账号自动使用 BotArk 内置 mihomo 负载均衡代理（socks5://127.0.0.1:18800），代理分区强制走代理且拒绝「设为直连」保存；开启「允许直连」后才恢复 system 直连。新增 IPC getForbidDirect/setForbidDirect 持久化到 forbid-direct.json。
- 上一版本附带的「本地锁定 / 禁止远程调度」保持不变，本版本单独把「直连（本机裸连）」与「锁定（禁止远程调度）」分开控制。

### Validation
- TZ=UTC npx vitest run 全量通过；npm run typecheck 通过；accountProxy.test.ts 17 用例通过（默认禁止直连走 18800 负载均衡代理、显式关闭开关后才走 system 直连）。

## [1.13.10] - 2026-12-25

### Added
- **本地使用中 标记写回 VPS 与账号/分组远程调度锁定**：桌面把本机正在用的非 AIOA 独占 Bot 标到 VPS 的 `本地使用中/<平台>/使用中`（localUsage 组），支持右键 Bot「禁止远程调度（仅本地）」或分组菜单「锁定整组禁止远程调度」，写入 `本地使用中/<平台>/本地锁定` + `localLocks`；VPS REST 与 Hark RPC（sendMessage/createProject）对锁定账号返回 403 `account_locked_local_only`，本机桌面不受限。

### Fixed
- **侧栏「本地使用中」过滤计数恒为 0**：v1.13.9 误把整棵 VPS 子树（含全部真实组）的 619 个 handle 全部记为 `VPS only`；现在只把 `AIOA使用中` 根下的非 localUsage handle 记为 VPS 独占，并自动清理被污染的旧 key。

## [1.13.9] - 2026-12-24

### Fixed
- **停止把真实分组与 `mmee` 清掉**: 同步剪枝不再因 `retiredGroupIds`/`deleteGroupIds` 删除非暂存的真实分组，远端缺失的真实分组改为从本地推送重建，不再在本地删除；远端删除的分组也不会再从桌面消失。
- **保护 VPS HX-AIOA 整棵子树**: 同步视图只保留 AIOA 根下真实分组的名字与 bot，父级和同级顺序交还 VPS；metadata patch 忽略这些分组的 `parentId`/顺序，剪枝跳过整棵子树；`applyLocalView` 不再把失组 bot 塞回 `groups[0]`。
- **桌面侧栏三分类视图**: 新增 `全部` / `本地使用中` / `VPS 独占` / `未使用（纯净）` 过滤条，基于消息、会话、Hark 项目和 VPS AIOA handle 派生，不持久化、不改真实分组树。

### Validation
- `TZ=UTC npx vitest run` 120 文件 859 用例通过；`npm run typecheck`、`npm run build` 通过。

## [1.13.8] - 2026-12-24

### Fixed
- **撤销 v1.13.7 的 AIOA 三根/合成分组树，恢复纯用户嵌套分组**: 移除 `AIOA使用中` / `本地使用中` / `未使用` 三根、平台合成组 (`Hark`/`Meta Muse` 等) 与 `使用中`/`空闲` 状态组，以及最多三级限制和选中 bot 自动移组。启动加载工作区时自动清理这些合成组、把真实子组提升到顶层（保留 `定时任务` → `Pro2` 这类真实嵌套），并把落进合成组的 bot 还原：先按历史同步基线 (`bot-group:<handle>`)，再按升级前快照的已知归属，最后按平台最大真实组兜底，不丢 bot；修复幂等。
- **同步层保护 VPS 的 AIOA 树**: 同步 diff / metadata patch / web·mobile 接收端 / renderer bridge 都会剥离 AIOA 合成组，`resolveSync` 不把 AIOA 组加入 `deleteGroupIds`，本地同步基线里的 AIOA 键在启动同步前清理（保留 `botark-remote-mirror-v1` 的地址与 token）。桌面既不删除也不拉回 VPS 的 AIOA 树。

### Validation
- `TZ=UTC npx vitest run` 120 个文件 859+ 用例通过；`npm run typecheck`、`npm run build` 通过。
- 用复制到独立数据目录的用户工作区在 Xvfb 隔离实例中启动新构建：侧栏恢复 8 个真实分组、619 个 bot；7 只错置 bot 回到 `HX-Pxy`(4) / `Pro2`(1) / `mmee`(2)；三根/合成组消失；本地同步基线的 AIOA 键被清掉，只保留真实组。未操作正在运行的用户实例。

## [1.13.7] - 2026-12-23

### Added
- **HX-AIOA #906 三类使用归属分组树**: 侧栏一级固定 `AIOA使用中` / `本地使用中` / `未使用` 三个根 (id 与 HX-AIOA 相同: `g_root_aioa` / `g_root_local` / `g_root_idle`), 旧扁平分组按 HX-AIOA 的映射自动挂到根下 (`AIOA`/`待命`→AIOA使用中, `满额度`/`额度0`→未使用, 其余→未使用), 原 id 与成员不变; 最多三级 (setParent/placeBeside 超 3 级拒绝); 读取 HX-AIOA metadata 的 `order` 排序. 桌面选中 Bot 即标记进 `本地使用中/<平台>/使用中`, 换选后上一只回 `未使用/<平台>/空闲` (AIOA使用中 的不动). (botark#75 第 3 条, HX-AIOA#906)

### Validation
- `TZ=UTC npx vitest run` 119 个文件 854 个用例通过; `npm run typecheck`、`npm run build` 通过; Playwright 真实渲染器 (vite + seeded 扁平 workspace) 验证迁移后三根可见, `selectBot` 后路径 `本地使用中/Dot/使用中`.

## [1.13.6] - 2026-12-23

### Fixed
- **Muse 额度管理刷新永远失效**: 对齐上游 qybaihe/botark 的 Muse quota 实现 (我们缺了 a77c5fb + d3530b06 两轮修复). 换入上游完整 `src/main/muse-native/quota.ts`: 多路由 HTML/chunk 候选发现 + 真实 POST 校验 + React Flight `$` 引用解析 + RSC/只读 REST 兜底 + 15s/12s/20s 超时; `partitionFetch` 补 Chrome UA/Sec-CH-UA/Sec-Fetch-Site/Dest/Mode/Origin 头 (缺了会被 Meta 边缘 403, 旧代码还误判 signed_out), 并传 accountId 让 action id 缓存按账号+部署; snapshot 增 errorCode/errorStatus.

### Validation
- 上游 quota 回归 24 用例通过; `TZ=UTC npx vitest run` 118 个文件 850 个用例通过, `npm run typecheck` 通过.

## [1.13.5] - 2026-12-23

### Fixed
- **Muse 偶发 No chat composer found in muse.ai DOM**: 页面没加载完时 (muse.ai ERR_TIMED_OUT / VM wake / 换出口后), DOM 回退 (hook=dom) 第一次找不到输入框就抛错. 现在 DOM 回退最多等 5 秒 (20×250ms) 等输入框出现, hook 的 ready 也只在真实找到输入框后才为 true; 仍找不到时重载一次 muse.ai 并给出「Muse 页面还没加载好（找不到聊天输入框），已重新加载 muse.ai，请重试」的可读提示.

### Validation
- 新增 `src/main/muse/hookScript.test.ts` (等待后出现 composer 成功 / 一直无 composer 5 秒后抛错); `TZ=UTC npx vitest run` 117 个文件 826 个用例通过, `npm run typecheck` 通过.

## [1.13.4] - 2026-12-23

### Fixed
- **Muse rotate 10s 期限被锁等待吃掉**: `checkExitDeadlineAt` 在等代理池锁之前就算, 锁一忙期限就过期 -> probed 0 直接 409; 改为在取得锁后按 `checkExitBudgetMs=14s` 起算, 且 probed>0 时不再回退重扫 UR 池.

## [1.13.3] - 2026-12-23

### Changed
- **Muse rotate 诊断**: Muse rotate 无可用出口的 409 文案带上试过的候选数, 服务日志记录 `[muse-proxy] rotate assigned/no accepted exit` 与 probed, 便于定位 10s 期限内扫了多少出口.

## [1.13.2] - 2026-12-23

### Fixed
- **网页端 Muse 轮换 IP 网关超时**: v1.13.1 的 Muse 出口准出探测 (leaseThrough) 沿用 6 路并发的通用试探, 候选多时一个 rotate 要 20s 以上, 撞穿网关 20s 超时还占住代理池锁; 现在 Muse 检查改为 24 路并发, 每次 rotate 设 10s 总期限 (到点返回 409, 不再拖死网关).

### Validation
- `TZ=UTC npx vitest run` 116 个文件 824 个用例通过, `npm run typecheck`、`npm run build` 通过.

## [1.13.1] - 2026-12-23

### Fixed
- **网页端 Muse 换出口**: REST `POST /api/v1/accounts/:id/proxy/rotate` 没把账号平台传给分配器 (Hark 专用探活、Muse 旧出口冷却都没启用); 现在传账号平台, 且 Muse 账号用 `leaseThrough` 做 muse.ai 准出探测 (HTTP 503 `lease_rejected` 判 refused), 与客户端自动换出口一致, 不再挑到 muse.ai 拒绝的出口.

### Validation
- `TZ=UTC npx vitest run` 116 个文件 823 个用例通过, `npm run typecheck`、`npm run build` 通过.

## [1.13.0] - 2026-12-23

### Added
- **侧栏嵌套分组**: 分组可设上级分组 (`parentId`, 旧数据不迁移, 缺省即顶层). 侧栏按树缩进显示, 折叠父分组连同子分组一起收起; 「管理分组」对话框与设置「侧边栏分组管理」每行有上级分组选择器, 上移/下移只在同级内移动, 拖到别的行即并入那一层; 侧栏里把分组标题拖到另一分组标题上即设为其子分组. 不能把分组放到自己或自己的子孙下; 删除父分组时子分组上移到它的上级, 组内 Bot 移到上级分组.
- **与 VPS 双向分组同步, 离线后可追平**: 三方比对 (本地 / VPS / 上次同步基线) 新增每个分组的上级分组和每个同级列表的顺序. 只有本地改的自动推送, 只有 VPS 改的自动拉回本地, 两边都改的才留在逐项确认对话框. 推送带 `parentId` / `order` 和 `baseRev`; VPS 返回 409 `stale_rev` 时重新比对重试一次. 启动、窗口聚焦、联网和每 5 分钟各比对一次; 先读新接口 `GET /api/v1/workspace/groups` 的 `groupsRev`, 与本地签名都没变 (且 30 分钟内同步过) 就跳过. VPS Web UI 收到的元数据补丁也会带上上级分组. (botark#75, HX-AIOA#906)

### Validation
- `npx vitest run src/shared src/renderer src/main/mobileSync src/main/web` 62 个文件 521 个用例通过; `npm run typecheck`, `npm run build:web` 通过.


## [1.12.1] - 2026-12-23

### Fixed
- **Muse 换出口卡顿**: 换出口探测 (leaseThrough) 此前按批 `Promise.all`, 一个死候选的 20s 超时会拖住同批全部结果; 现在任一候选回 `ok` 就立刻结束整轮探测, 单个 lease 探测另设 8s 截止. 内置 mihomo 的 `botark-load-balance` 探活间隔 300s -> 60s. 节点表更新改为外部控制器 `PUT /configs?force=true` 热重载, 不再 kill 重开 mihomo 进程, 走 18800 的账号连接不再全断 (此前最多 8s).

### Validation
- Muse 换出口优化: `TZ=UTC npx vitest run` 114 个文件 801 个用例通过, `npm run typecheck`、`npm run build` 通过; 隔离 mihomo 1.19.30 实测同一 pid 完成 `PUT /configs?force=true` 热重载, reload 后既有连接继续收发; 换出口探测单测: 同批 2s 死节点不再拖住 (返回 <1s).

## [1.12.0] - 2026-12-23

### Added
- **回调新增 `run.started` / `run.failed`**: 收下一次发送后, 上游第一个思考 / 工具 / 正文片段到达时投一次 `run.started`; 上游失败 (连不上 / 出口 IP 被拒 → `upstream_unreachable`, 用量封顶 → `quota_limit` 并附 `{used,total,resetAt}`, 401 → `auth`, 其他 → `other`) 且回合还没开始时立刻投 `run.failed`, 之后不再投 `run.started`. 注册时 `events` 可选这两个, 只订 `message.completed` 的旧回调收不到; `notify:false` 对所有事件生效. Hark 任务以 `cost_capped` / `failed` 结束且没有输出时, `message.completed` 现在立即以 `status: "error"` 结束, 不再空等. (HengXin666/HX-AIOA#1055)
- **Hey Momo 平台接入**: heymomo PlatformId + HeyMomoAdapter (Cookie 会话, SSE 流式). 主进程 heymomoClient / heymomoIpc / heymomoStore; AddBotDialog 新增粘贴 Cookie 的 HeyMomoConnectStep. (#74)

### Validation
- 分组树与双向同步: `npx vitest run src/shared src/renderer src/main/hark src/main/web src/main/mobileSync` 603 个用例全部通过 (新增 groupTree / vpsSyncTree / 远端树拉取与推送 / 触发器 / 补丁 parentId 用例); `npm run typecheck`、`npm run build:web` 通过. 未起 GUI.
- npm run typecheck / npm run build 通过; xvfb 隔离 Electron: 新建 Bot → 选 Hey Momo → 粘贴 Cookie → 建 Bot 成功, 账号 online (handle loli69); POST /api/beta/gate/join 后 6 号 setup ready, UI 发消息拿到真实 Momo 回复 (新加坡大雨 25°C).

## [1.11.2] - 2026-12-23

### Fixed
- **客户端主进程内存**: 启动时不再为代理存储里的每个账号打开存储分区 (此前 600 多个分区常驻约 1 GB), 改为第一次用到时打开, 打开时先挂阻断代理规则再套账号代理, 不会走真实 IP; Hark 活动监视去重只存消息指纹, 不存整份 JSON; REST API 事件回放缓冲加 1000 条上限.

### Validation
- `npx vitest run src/main src/shared` 539 个用例中 538 通过 (余下 `mcp/hub.test.ts` 计时用例单跑通过, 与本改动无关); `npm run typecheck` 通过.

## [1.11.1] - 2026-12-20

### Fixed
- **mmee 组的 Muse 账号加载不出会话/定时任务/连接器**: 账号绑定的出口代理大部分已死, 活着的被 muse.ai 以 `503 lease_rejected` 拒租, `lease-vm` 失败后 native 回落页面 hook 仍走同一个出口, 导致 sessions/goals/memory/tasks/connectors 全 `needs gateway`. 现在 `lease_rejected`、超时、隧道失败和 WSS 403 记为 egress 错误, gateway 每次 connect 最多换 3 次出口, 从池里每批 6 个候选带该账号 cookie 试 lease 选 muse 接受的出口; 只换已配代理的账号, 不回落直连, 同账号单飞、全局最多 2 并发. (#72, #73)

### Validation
- 先红后绿: `ff1a133` 只有测试 (5 个失败); 修复后 `TZ=UTC npx vitest run` 113 个文件 775 个用例通过, `npm run typecheck`、`npm run build`、`npm run build:web` 通过.
- 隔离 Electron (独立 userData, cookie 与代理配置只读副本, 用完已删) 跑真实 `MuseNativeRegistry`: 改前 `lease-vm 503`; 改后 3 个 mmee 账号 (1 个被拒出口, 2 个死出口) 都换到可用出口, Noise 握手成功, `sessions.list` 返回 ok.

## [1.11.0] - 2026-12-20

### Added
- **侧栏分组可以调整顺序, 并同步到 VPS**: 设置页「侧边栏分组管理」和侧栏「管理分组」对话框新增拖动排序 (原生 HTML5 拖拽, 手柄拖动, 落点指示线) 与上移/下移按钮. 顺序就是 `groups` 数组下标, 沿用已有持久化, 不加字段也不迁移; 调整顺序会触发自动推送, VPS 收补丁时按桌面顺序排列补丁里的分组, VPS 独有分组留在原位. (#67, #68)
- **同步到 VPS 先比对、逐项确认, 也能把 VPS 的改动拉回本地**: 以前「同步分组与名称」和自动推送按本地覆盖 VPS 上新建的分组和移动. 现在按 本地 / VPS / 上次同步基线 三方比对分组存在与名称、分组顺序、Bot 名和所在分组; 有不同时弹窗逐项选 用本地 / 用 VPS / 跳过 (只一边改的默认取改的一方, 冲突默认跳过). 用 VPS 的写回本地, 用本地的推 VPS, 删 VPS 组走新字段 `deleteGroupIds` (空了才删). 自动推送与一键同步只推仅本地的改动, 其余记为待确认并在设置页提示. 基线按 VPS 地址存在 `botark-vps-sync-base-v1`. (#69, #70)

### Validation
- `TZ=UTC npx vitest run` 111 个文件 766 个用例通过; `npm run typecheck`, `npm run build`, `npm run build:web` 通过.
- xvfb 隔离: 分组拖动/上移/下移/刷新后保留 (Web 与桌面 Electron 独立 `BOTARK_DATA_DIR`); 两个独立进程 (web 当 VPS + 桌面端) 实测三方比对、逐项确认与待确认. 用户运行中的 BotArk 没有动.

## [1.10.0] - 2026-12-20

### Added
- **同步到 VPS 带上额度, VPS 不再每 5 分钟自己请求全部账号额度**: 元数据补丁新增 `quotas`, 桌面端按账号邮箱发 15 分钟内 (`MIRRORED_QUOTA_FRESH_MS`) 的最新额度, 额度样本变化也触发自动推送. VPS 把镜像额度记在自己同邮箱的账号下 (`source: 'mirror'`); 定时采集遇到新鲜镜像额度就跳过, 超龄 (桌面离线) 才自己请求; 手动刷新照旧实时读取. (#64, #65)

### Fixed
- **同步后 VPS 侧栏留下本地没有的空分组**: VPS 导入账号时先把 bot 放进暂存组 ("Hark 远程同步" "同步" "muse"), 补丁再把 bot 移走, 留下空组; 本地删掉的分组也不会传过去. 现在补丁应用后删除 空 + 本次全量分组列表里没有 + (暂存组名 或 服务端记录的 `retiredGroupIds`) 的分组; VPS 上手建的分组保留. 升级前就被删、且早于上一次推送的本地分组无法证明来自同步, 保留不删. (#64, #65)

### Validation
- `TZ=UTC npx vitest run` 108 个文件 746 个用例通过; `npm run typecheck`, `npm run build`, `npm run build:web` 通过.
- 隔离数据目录 + xvfb 两个 web 进程 (新分支 / 旧 main) 对照: 旧版推送后留下空 "Hark 远程同步" 和已删 "Old", 新版只剩本地分组, 行下额度条来自镜像额度. 用户运行中的 BotArk 没有动.

## [1.9.0] - 2026-12-20

### Added
- **额度分两条线显示: 日/周额度和月额度各看各的**: 以前同时有短周期额度 (Hark 每日, 或周额度) 和月额度的账号, 侧栏 Bot 行只显示剩余最少的那一档 (底部一条线 + 角标), 看不出是哪一档紧. 现在两档都有时, 行内预览下方画两行 `日/周 · 进度 · 剩 x% · 重置时间` 和 `月 · 进度 · 剩 x% · 重置日期`; 短周期重置距读取超过 36 小时记为周. 只有一种额度的账号、收起栏和置顶卡片保持原样. (#61, #62)

### Fixed
- **渲染进程空闲时约 36% CPU**: Hark 状态轮询值没变也换新 `accounts` 对象, 加上 `BotList` 的 `onSelect` 每次新建, 让侧栏约 120 行在每次轮询全部重渲; 主窗失焦/最小化时无限动画和大号 GrokBotMark 仍持续出帧. 现在 `patchAccount` 无变化不换对象, 选中回调稳定让行 memo 生效, 时间格式器复用, 主窗失焦或隐藏时暂停无限 CSS 动画与 GrokBotMark 循环. 隔离实例实测: 静止失焦 3.5%→0.2%, 账号频繁变化聚焦 70-118%→37-41%. (#59, #60)

### Validation
- `TZ=UTC npx vitest run` 106 个文件 733 个用例通过 (新增 `quotaAvailability.test.ts` 3 个, `accountStatus.test.ts`, `quotaFetchStatus.test.ts`); `npm run typecheck`, `npm run build`, `npm run build:site` 通过.
- xvfb 隔离浏览器截图 (亮/暗) 核对 日+月、周+月、单一额度 样例, 两行无截断; 用户运行中的 BotArk 没有动.

## [1.8.13] - 2026-12-20

### Fixed
- **悬浮任务窗内存涨到 20GB**: 「BotArk 任务」悬浮窗里每个小尺寸 GrokBotMark 头像（sizePx<48）只把 isPlaying 设为 false，但 motion engine 的 rAF 循环仍会启动并反复重建 SVG DOM，detached DOM / 事件监听器一路堆积（强制 GC 后 VmRSS 12.3GB→151MB、nodes 3370→975、jsEventListeners 37148→188）。现在小尺寸实例同时设 isStatic: !playing，走静态帧路径，不再启动 rAF。

### Validation
- `npx vitest run` 104 个文件 728 个用例通过；`npm run typecheck:web`、`npm run build` 通过。
- 隔离数据目录 + xvfb Electron 新构建实例: 悬浮窗 DOM nodes 408→125、jsEventListeners 168→176、VmRSS 222→153MB，无持续增长；用户运行中的实例未动。

## [1.8.12] - 2026-12-20

### Added
- **账号热更新: 号池和外部导入的新账号不用重启就会出现**: 原来的自动导入只在 `/api/register/status` 的注册作业结束时触发, 通过 `POST /api/accounts/import` 或直接改 Hark 号池 `accounts.json` 加的账号没有通知, 只能重启页面才看得到; 直接写 `remote-hark-accounts.json` / `remote-muse-accounts.json` 也要等下次启动. 现在 Hark 号池每 15 秒读 `/api/accounts/export` 的邮箱快照, 只把新增的邮箱交给现有 `syncHarkPool({emails})` 导入 (首轮记 baseline, 已删除的账号不会复活), 并每 5 秒兜底重扫远程 Hark/Muse 导入表. 设置 → 全局总览与巡检顶部新增「账号热更新」按钮, 一次重扫所有账号来源并显示 新增/已存在/失败 数.

### Validation
- `npx vitest run` 104 个文件 728 个用例全部通过 (新增 `harkPoolWatch.test.ts` 3 个、`accountHotReload.test.ts` 1 个、`harkPoolSync.test.ts` 增 2 个); `npm run typecheck`, `npm run build` 通过.
- 隔离数据目录 + xvfb Electron 实测: 号池导出里新增 `e2e-hot-new@example.com` 后 13.1 秒, 页面没刷新 (同页标记仍在) 就出现 `Hark e2e-hot-new` 的新 Bot (控制台 `[hark-pool] hot update {newEmails: Array(1), added: 1, failed: 0}`); 打开 设置 → 全局总览与巡检 点击「账号热更新」, 提示 `账号热更新完成：新增 1 个，已存在 0 个，失败 0 个` 并新增 `Hark e2e-btn-old` 账号. 用户的运行中 BotArk 没有动.

## [1.8.11] - 2026-12-19

### Fixed
- **Hark 账号能收发消息就算在线, 不再动不动闪成离线**: 以前 `HarkAdapter.connect()` 把 `authStatus` 的任何 `signedIn: false` 都当离线, 不分 "会话真失效" 和 "这次探测超时/代理出口被 Cloudflare 403"; connect 时也不换 IP, 渲染端修复循环 3 次 * 5 秒赶不上主进程换 IP 的冷却, 之后一直离线; 发送遇到 Cloudflare 403 还被 `statusAfterSendFailure` 判成 `error`; `connectAccount` 连完清空 `statusDetail`, 离线原因丢了. 现在新增 `harkConnectivity` 把探测结果分成 在线 / 未登录 / 出口不通 / 瞬时失败: 单次超时或抖动只重探一次, 不掉线; 出口不通 (403 Cloudflare, 代理连不上, 反复超时) 自动换代理池出口再探, 最多 3 次, 间隔 2/5/10 秒, 换不到或用尽才离线并写明原因, 之后每 10 分钟慢速重查一次; 未登录直接离线, 写 "需要重新登录 Hark", 不换 IP. 发送遇出口类失败保持在线并在后台自愈. 主进程 `authStatus` 新增 `unavailable` 标记. (#57)

### Validation
- `npx vitest run src/adapters/hark` 新增 `harkConnectivity.test.ts` 9 个用例通过 (瞬时失败保持在线, 403 换 IP 后在线, 换 IP 用尽离线带原因, 代理池无出口离线带原因, 未登录不换 IP 等); `TZ=UTC npx vitest run` 102 个文件 720/721 通过, 唯一失败的 `src/main/mcp/hub.test.ts` 单独重跑通过 (与本改动无关的计时用例); `npm run typecheck`, `npm run build` 通过.

## [1.8.10] - 2026-12-19

### Fixed
- **Docker 镜像里没有 mihomo, 代理池负载均衡入口一直起不来**: `build/mihomo` 在 `.gitignore` 里, VPS 从源码 `docker build` 时打不进去, 1.8.7 起日志一直 `[mihomo] spawn error spawn mihomo ENOENT`; 迁到共享入口 `127.0.0.1:18800` 的账号出口不通 (`ERR_TUNNEL_CONNECTION_FAILED`), AIOA 发消息拿到 502. 现在 Dockerfile 构建阶段按固定版本 (v1.19.30, linux-amd64-compatible) 下载并校验 sha256 放进 `build/mihomo`, 打包后检查 `resources/mihomo` 存在, 缺了直接构建失败. (#55)

## [1.8.9] - 2026-12-19

### Fixed
- **网关读上游失败时随机换代理池出口并重试**: 以前网关读 Hark 的会话消息 (`/sync/poll` 失败被静默吞掉, 返回空), 历史, 额度 (`/billing/summary`), 项目列表时出口坏了只报错, 不喂出口自愈看门狗, 看门狗也只管有人在看的账号; 换出口时按池顺序取第一个, 刚失败的旧出口还会被挑回来. 现在这些读取遇到出口类失败 (网络错, 超时, 403/407/408/429/5xx) 60 秒内第 2 次就从代理池里随机挑一个能到 app.hark.com 的节点换上 (同账号串行, 限频照旧), 旧出口与被 Cloudflare 拦的节点冷却 10 分钟, 断开复用连接后这次读取重试一次; 不需要 live watcher, 永不退回直连, 不共用别的账号的独占 IP. (#53, #54)

### Validation
- `npx vitest run src/main/hark src/main/proxy src/main/web src/shared/proxyPool.test.ts` 32 个文件 212 个用例通过 (新增 `harkEgressRetry.test.ts`), `npx tsc --noEmit -p tsconfig.node.json` 通过.

## [1.8.8] - 2026-12-19

### Fixed
- **长任务的后续回复照样回调**: 1.8.6 首条回复之后 30 分钟没新回复就投 `final` 停盯, 不看 Hark 是否还在跑, Agent 做了 47 分钟才写完的正文接收方收不到. 现在 Hark 还在跑这个会话就一直盯 (最长 6 小时), 只有 Hark 不再跑且没新回复才投 `final`; 取不到会话状态时才按 30 分钟静默算. 首条回复 30 分钟还没来但 Hark 仍在跑也接着等. (#51, HengXin666/HX-AIOA#776)
- **首条回复不再拿到上一回合的旧回复**: 发送前先记下会话里已有消息的 id, 首条 `pollReply` 带 `afterMessageIds` 只认之后的新消息; 以前同一会话正忙别的请求时, 会把最新一条旧回复 (带旧附件) 当成这次的首条回调出去. (#51)

### Validation
- `npx vitest run src/main/web/` 7 个文件 63 个用例通过 (新增 2 个: 发送前已有的消息不算首条; Hark 仍在跑时没新回复也接着盯), `npm run typecheck` 通过.

## [1.8.7] - 2026-12-19

### Changed
- **内置 mihomo 改为单端口多代理负载均衡**: 以前每个 vless 协议节点各占一个 127.0.0.1 SOCKS 监听端口，实测 519 个上游就有 519 个监听端口。现在所有节点放进一个 `load-balance` 代理组（round-robin），只开一个共享 SOCKS 入口 `127.0.0.1:18800`；节点存活改用 mihomo controller socket 的 delay 接口逐条验证，不再为每个候选节点开端口。手机中转的 87 个鉴权监听端口也合并成一个 `0.0.0.0:29800` 的负载均衡入口。旧的 per-port 账户配置和代理池条目在升级时自动迁移到共享入口。
- **代理模块从 Muse 目录移到通用 `src/main/proxy/`**: `accountProxy` / `mihomoManager` / `protocolNodes` / `proxyProbe` / `proxySubscription` / `nodeMaint` / `urPool` / `subscription` / `proxyCredentials` 以及 `proxyHealthCheck` / `proxyTransport` / `proxyUrl` 统一归到通用 proxy 模块，跨平台引用改走新路径（仅移动，无行为变化）。

### Validation
- `npx vitest run` 100 个文件 699 个用例全部通过，`npm run typecheck`、`npm run build` 通过。
- 真实 mihomo 1.19.30：519 个上游的新配置只生成 1 个 listener 和 1 个 load-balance 组；经单端口 8 次请求返回 7 个不同出口 IP，round-robin 生效。

## [1.8.6] - 2026-12-18

### Fixed
- **回调覆盖整个回合, 不只首条回复**: 以前每次发送只在第一条回复落定时投一次 `message.completed`, 之后 Agent 再回的几条 (先回 "收到", 做完再回正文) 接收方只能自己定时去取, HX-AIOA 群里桥接的云 Agent 后续回复因此晚到最多 60 秒, 静默 30 分钟后的回复直接丢. 现在首条之后 BotArk 继续盯这个会话 (Hark 同步流, 不占接收方额度), 每条回复落定就投一次 (`replyTo` 不变, `final: false`); 下一条用户消息, Hark 不再跑这个会话, 30 分钟没新回复或盯满 2 小时时再投一次 `final: true` 的结束标记. 回调体新增 `final` 字段. (HengXin666/HX-AIOA#757)

## [1.8.5] - 2026-12-18

### Added
- **分组归属与账号名称同步到 VPS BotArk**: 设置与账号里 "同步到 VPS BotArk" 卡片新增 **同步分组与名称** 按钮, 只调用 VPS 已有的 `POST /api/v1/workspace/metadata` (沿用同一个 `bk_` API Key), 发送 `groups[{id,name}]` 和 `bots[{matchHandle,name,groupId}]`, 按账号 handle 匹配远端账号, 本地为准; 不调用 `accounts/import`, 不发送任何 session 或凭据. 本地分组, bot 名称或归属变化后 5 秒自动推送一次 (失败后 60 秒内不重试, 只在桌面端且已填 VPS 地址与 Key 时启用). 远端分组先按 id 再按名称对应, 本地改名的分组在远端就地改名. VPS 端无需改动. (#44)

## [1.8.4] - 2026-12-15

### Fixed
- **同一会话的 Hark 附件不再全部返回同一张图**: 附件磁盘缓存键原先截掉整个查询串, 而 Hark 附件地址形如 `/api/files/<会话>/artifact?key=<对象>`, 同一会话的附件全撞成一个条目, 取回来都是第一张. 现在只去掉签名参数 (X-Amz-*、X-Goog-* 等), 其余查询串保留并排序; presign 回应里没有所要的 key 时只认唯一的 URL, 不再拿别的文件的. 旧的错条目不会再被读到, 自然失效. (#41, #42)

## [1.8.3] - 2026-12-15

### Added
- **REST 发消息接口支持图片附件**: `POST /api/v1/bots/{id}/messages` 与 `POST /api/v1/accounts/{a}/projects/{p}/messages` 接受可选 `media: [{name, mimeType, data(base64)}]` (仅 image/*, 单张 <=10MB, <=9 张), 先上传成 Hark 附件再随消息发出; text 可空但不能和 media 同时为空. 供 HX-AIOA @ 云 Agent 时转发群图片. (#33, #39)

## [1.8.2] - 2026-12-15

### Fixed
- **KDE Wayland 任务栏显示 BotArk 图标**: BotArk 运行时写入的 `botark.desktop` 和图标本身正确, 但已在运行的 Plasma 在文件写入前查过 `botark` 并缓存了失败结果, 不会自己刷新. 现在写入或更新这两个文件后同步跑 `kbuildsycoca6` 并广播 KIconLoader 的 iconChanged, 在主窗口出现前完成; 非 KDE 环境静默跳过. 已经卡住的旧 Plasma 会话需要重启 plasmashell 或重新登录一次. (#36)

### Changed
- 各语言 README 的下载说明统一为只发 Linux AppImage; 官网去掉过期的 v0.9.0 版本标. (#37)
- `src/shared/ipc.ts` 按平台拆成 9 个文件, 原路径只做重导出, 声明逐行不变. (#37)

### Validation
- `npx vitest run` 96 个文件 672 个用例, `npm run typecheck` 通过.
- 真实 KDE Plasma 6 Wayland 会话: KWin 看到 `desktopFileName=botark`; 只重启 plasmashell 后同一窗口立即显示 BotArk 图标.

## [1.8.1] - 2026-12-14

### Fixed
- **主库换数据目录后从库自动重推账号**: 从库记住主库的 nodeId. VPS 主库换成全新数据目录 (例如重建 Docker 卷) 后 nodeId 变化, 从库会从头读取新主库, 并把本机日志里的全部账号操作按原 id 重推一次, 主库按 id 去重; 过程中不会删除任何账号. 第一次连上主库只记下 nodeId, 不重推. (#30)

### Validation
- 新增内存假主库用例: 首次连接不推送; 主库换 nodeId 后新主库收到全部账号且 id 不重复, 从库不删账号, 之后继续从新主库拉取. 两个用例在 1.8.0 上失败.
- `npx vitest run` 96 个文件 671 个用例, `npm run typecheck` 通过.

## [1.8.0] - 2026-12-14

### Added
- **VPS 主库与桌面从库双向同步账号**: VPS/Docker (`BOTARK_WEB=1`) 是主库, 桌面配置了镜像地址和 token 后自动作为从库. 本机添加 / 删除 / 改名账号的操作在写入日志时立即推送给主库, 主库的操作经一条长轮询 (`GET /api/v1/account-ops?after=N&wait=25`) 拉回, 没有定时器; 冲突以主库到达顺序为准. 只有显式的删除操作会删账号, 空的或新的对端不会删任何东西; 一次把 ≥2 个账号清空的批次里的删除会被拒绝. 游标存 `account-sync.json`, 失败退避 5 秒到 5 分钟, 设置里可关闭. (#20)
- **实时并发面板**: 额度页顶部显示所有账号正在跑的任务数、子任务数、工作中账号数和实时跟随数, 默认只列运行中的账号. 数据来自已有的状态监视器和会话同步流, 不新增对 Hark 的请求; 变化在 250ms 内合并成一次推送, 没被跟随过的账号显示 "未跟随" 且不轮询. (#26)

### Fixed
- **后台会话保持最新**: 切到别的会话后, 已打开且在工作的会话不再断开同步流; 切回去直接显示最新状态, 不再先看到旧消息再回放. 同一窗口 50ms 内的帧合并成一次刷新, 重连快照不重发未变化的消息, 健康的流不再每 45 秒重连; 后台快照轮询降为 5 分钟一次兜底. (#22)
- **远程额度逐个显示**: 每个账号的额度读到就写入, 不再等全部账号扫完 (数百个账号一轮要 3 分钟以上, 期间刷新页面就全丢). 同一时间只跑一轮, 跳过 4.5 分钟内读过的账号, 最久没读的先读. 刷新失败时保留上次的值, 进度条变淡, 悬停显示数据时间和失败原因. (#24)

### Known limits
- 主库换成全新数据目录 (nodeId 变化) 后, 从库不会自动重推历史操作, 只是不删除任何账号.

### Validation
- 每个 PR 的 CI (typecheck, vitest, Linux AppImage 打包) 通过; `npx vitest run` 94 个文件 666 个用例.
- 同步: 真实 HTTP 主库路由 + 真实从库的集成测试, 以及 Xvfb 里独立数据目录的主库 + 桌面从库端到端验证.
- 并发面板: 40 个账号的模拟数据.

## [1.7.4] - 2026-12-14
## [1.7.5] - 2026-12-14

### Added
- **Muse 注册服务凭据接入**: BotArk REST 新增 `POST /api/v1/accounts/muse-import` / `GET /api/v1/accounts/muse-imports`, 接收 Muse 自动注册服务推送的 email, inboxUrl, cookies; 写入账号自带 Chromium partition 的 `hatch_sess` 等 cookie, 并在 Web UI 自动生成 `Muse · <local>` bot, 无需再次邮箱验证码登录.


### Added
- **账号操作日志**: 新增只记录 添加 / 删除 / 改名 账号的原子追加日志 (`account-ops.jsonl`, 每条整行写入并 fsync, 崩溃留下的半行加载时跳过). 不改变账号表的重复操作不落盘; 启动补录只为日志里从未出现过的账号补 add, 已删除的账号不会被旧缓存复活. 这是后续 Docker 主从同步的底座.

### Fixed
- **悬浮窗在 KDE Wayland 可用**: 通过 KWin 脚本保持置顶与位置, 内容由主窗口实时推送, 不再停在旧快照.
- **通知点击直达输入框**: 点击任务通知会打开主窗口, 切到对应会话并聚焦输入框.
- **KDE Wayland 任务栏 / Alt-Tab / 通知显示 BotArk 图标**: BotArk 本来就以原生 Wayland 客户端运行 (app_id `botark`), 但 AppImage 不安装 .desktop 文件, KDE 找不到对应条目只能显示通用的 Wayland 图标. 现在 AppImage 启动时写入 `~/.local/share/applications/botark.desktop` (Icon / StartupWMClass 与 app_id 一致; 同目录有 `BotArk.AppImage` 软链时指向软链, 升级后不失效) 和 hicolor 图标, 内容不变时不重写.
- **悬浮窗只读**: 悬浮窗不再加载工作区 store, 不会用自己过期的内存状态覆盖主窗口保存在同一 localStorage 里的工作区.

### Validation
- vitest 与 `npm run typecheck` 通过.
- 隔离 Electron + Xvfb + KWin: 悬浮窗实时显示主窗口任务; 通知点击后主窗口输入框获得焦点; 改名后日志追加 rename, 重启不重复补录.

## [1.7.3] - 2026-12-14

### Added
- **每个子 Agent 都显示自己的实时动态**: 同一条消息派出多个子 Agent 时, 以前只有最新那个芯片会更新, 其余只剩 运行中 / 完成. Hark 的子 Agent 进度只靠 narration 的 lineHandle 区分, 现在每个 handle 写自己的芯片: 芯片名显示 handle, 显示当前动作和上一步, 可展开看最近步骤; 已完成的子 Agent 保留它最后做的事; 不带 handle 的主 Agent 行不再覆盖子 Agent 芯片. 只复用已打开会话的同步流, 不新增连接.

### Validation
- vitest 与 `npm run typecheck` 通过, 新增按真实帧形状写的 reducer 用例.
- 隔离 Electron + Xvfb + 独立 user-data-dir + 本地假 app.hark.com: 3 个子 Agent (2 运行, 1 完成) 各自显示自己的动作, 只有 1 条同步流.

## [1.7.2] - 2026-12-14

### Fixed
- **Hark 连接只给手动打开过的会话**: 以前每个已登录 Hark 账号都挂 30 秒一次的后台状态轮询, 每个账号分区各留一条到 app.hark.com 的长连接, 四百个号就是四百条不关的连接, 把本机代理压到很高 CPU. 现在从没打开过的账号不轮询, 不保温, 不留连接; 启动探测和额度采集结束后立即关掉这些账号分区的连接.
- **打开过的会话空闲回收**: 不在前台且没有任务在跑的会话, 10 分钟后停掉轮询和同步流并关掉连接; 有任务时从任务结束才开始计时; 当前打开的会话不会被回收, 再点开即恢复.
- **待办条替第一个 Bot 轮询**: 没选中 Hark Bot 时侧栏待办条不再替列表里第一个 Hark Bot 轮询项目状态.

### Validation
- 相关 vitest 用例与 `npm run typecheck` 通过.
- 隔离 Electron + Xvfb + 独立 user-data-dir + 本地假 app.hark.com, 40 个 Hark 账号: 启动后 1.7.1 保持 40 条连接, 本版 0 条; 依次打开 3 个会话后 1.7.1 仍 40 条, 本版 3 条.

## [1.7.1] - 2026-12-12

### Fixed
- **Hark 号池同步慢**: 同步只导入本地不存在的账号，不再为已有的四百多个号逐个重写 cookie 并做在线会话探测；同时移除同步路径里没有使用的 /api/quota 全量请求，新号按小批量并行导入.
- **注册完成不自动导入**: BotArk 打开时会读取网关的注册作业状态，作业结束后只同步本次新增账号；同一作业只处理一次，应用晚于作业打开时也能补同步.
- **批量导入触发连接探测**: 批量导入不再为每个新号触发连接和状态探测，写完 cookie 后直接标记为可用，首次实际使用再走正常会话校验.

### Validation
- npm run typecheck、npm run build、npm test 通过；82 个测试文件 / 615 项测试通过.
- 隔离 Electron + Xvfb + 独立 BOTARK_DATA_DIR: 空工作区导入 452 个 Hark 账号，约 15 秒内生成 452 个账号分区，未触碰正在运行的 BotArk 实例.

## [1.7.0] - 2026-12-12

### Added
- **会话历史向上翻页**: Hark 项目/主会话滚动到顶部会自动加载更早的一页消息，保持当前阅读位置不跳动；加载失败可就地重试，不再需要退出重进才能看到历史.
- **后台页面保活**: 最多同时维护 30 个已打开过的 Hark 会话页面，后台按至少 30 秒的间隔刷新，切回页面时消息已经准备好；侧栏可直接看到后台新消息.
- **图片/附件缓存**: Hark 聊天图片和附件统一走磁盘读取缓存，并在渲染端做有上限的 LRU 缓存；页面切换或重新挂载时不会重复下载同一张图.

### Fixed
- **失联页面假活**: Hark 实时流断开后不再每 2 秒无限重连，改为 30 秒起步、指数退避到最多 5 分钟；连续失败会显示「同步中断」，连接恢复后自动清除.
- **后台刷新误重连**: 30 个后台页面使用错峰、限并发刷新，断线页面不会拖住其他页面的更新.

### Validation
- `npm run typecheck`、`npm run build`、`npm run build:web` 通过；`npm test` 82 个测试文件 / 615 项通过.
- 生产 Web 构建（隔离浏览器、假 Hark 数据）实测：历史消息 60 → 80 → 100 条，滚动锚点位置保持；30 个后台页面全部刷新且同一页面最小间隔 30.999 秒；后台消息已出现在侧栏预览；图片首次下载 1 次，切换页面返回后仍为 1 次；断线页面显示「同步中断」.

## [1.6.6] - 2026-12-10

### Fixed
- **自动换节点并发保护**: 只有已经建立 Hark 实时监听或正在发送任务的账号才参与自动换节点；全局最多同时执行 2 个换节点探测。即使 Hark 整体故障导致大量账号同时报错，也不会把几十个账号放大成几十轮代理池全量探测.
- **后台账号不误触发**: 纯后台状态轮询失败不会再为所有已登录账号创建换节点定时器；用户打开账号或任务进入 live 状态时仍会立即启用探活.

## [1.6.5] - 2026-12-10

### Fixed
- **Hark 出口断线自愈**: Hark 账号的代理出口现在每 90 秒自动探活；连续 2 次 Hark 同步/状态请求失败也会立即触发检查。当前节点失效或被 Cloudflare 拦截时，自动从代理池换一个真正能访问 `app.hark.com` 的空闲节点，正在进行的任务随后用新出口继续拉流，不再永久钉在死节点上.
- **自动分配边界**: 换节点会跳过被占用、连不通或被 Hark 拦截的候选；没有可用节点时保留原出口，绝不静默改成直连.
- **可见提示**: 账号代理面板提示 Hark 已启用自动探活与自动换出口.

### Validation
- `npm run typecheck`、`npm run build` 通过；`npm test -- --run` 78 个测试文件 / 602 项通过.
- 隔离 Electron + Xvfb + 真实 Hark 账号：先把账号代理改成死地址 `127.0.0.1:9`，约 25 秒内自动切换到新的 Hark 池节点（`https://...by-us-fmt-5-edge-7.bringyour.com:7149`），Hark 仍显示在线；未触碰用户正在运行的客户端.

## [1.6.4] - 2026-12-10

### Fixed
- **每个子 Agent 工具条独立显示**: Hark 的 `active_work` 现在按 `dispatchId` 映射到对应的 `run_subagent` 工具条。同一条消息里的多个子 Agent 不再共用底部一条进度：每个芯片都有自己的 `子 Agent <短 ID>`、独立状态/最近活动时间，或者该任务最后一条 narration.
- **空白芯片**: 多工具消息里原本没有 narration 的芯片不再留空；`active_work` 只提供任务级状态时显示该任务自己的最近活动时间，能和其他并行任务区分开.
- **状态清理**: `active_work` 移除某个 dispatch 或会话进入终态时，同步清掉对应芯片的进行中状态.

### Validation
- `npm run typecheck`、`npm run build` 通过；`npm test -- --run` 77 个测试文件 / 597 项通过.
- 隔离 Electron + Xvfb（真实 Hark 账号 oa1 会话）: 同一条消息的 3 个运行中 `run_subagent` 芯片分别显示 `子 Agent UUOCJX · 最近活动 21:32`、`子 Agent VMGXWA · 最近活动 21:34`、`子 Agent PLVZBW · Reading project guidelines`，不再有空白芯片.

## [1.6.3] - 2026-12-10

### Fixed
- **图片放大后无法拖拽、看不到边界**: 重写图片查看器的缩放/平移模型. 放大后按住图片即可拖拽, 平移范围按舞台与图片实际尺寸钳制, 四边和四角都能拖到; 不再依赖 `transform: scale()` 的居中裁切和不可控滚动区域.
- **缩放锚点**: 滚轮以鼠标位置为锚点缩放; 双击在 250% 与适应窗口之间切换; 缩放范围 100%–800%, 按钮、`+`/`-`/`0`、方向键与触控双指均可操作.

### Changed
- **图片预览统一**: 聊天图片灯箱、Markdown 内联图片、文档侧栏图片预览共用新的 `useZoomPan` + `ZoomPanStage` + `ImageZoomViewer`, 不再各自维护一套有缺陷的缩放逻辑.

### Validation
- `npm run typecheck` 通过; `npm test` 77 个测试文件 / 593 项通过.
- Playwright 真实浏览器: 244% 下从中心拖到右下/左上, 图片边缘与舞台边缘逐像素对齐; 滚轮、双击、键盘、重置、Esc 均实测通过, 截图核对四角文字.
- 隔离 Electron + Xvfb: 独立 `BOTARK_DATA_DIR`, 244% 下拖拽到右下边界 `EDGE_MATCH true`, 未触碰用户运行中的 1.6.2 AppImage 实例.

## [1.6.2] - 2026-12-09

### Fixed
- **子 Agent 进度显示**: Hark 的 `narration_update` 现在按 `messageId` 绑定到对应消息的 `run_subagent` 工具条，每条工具条显示自己的进度文本；消息结束后保留最后一行，不再把最新进度统一堆在聊天底部.
- **实时消息推送**: 打开的 Hark 会话通过 `conversationPatch` 增量推送消息和工具状态；主窗口关闭后台节流，Web Gateway 从后台恢复时主动重连，不再需要切换窗口才刷新.
- **已完成置顶清理**: 点击侧栏 Bot 条目时同步标记该 Bot 的待处理 Hark 项目为已读，直接点侧栏也能清掉“已完成 · 待我处理”置顶.

### Validation
- Desktop: `npm run typecheck`、`npm run build` 通过；Hark 同步状态单测 11 项、narration 解析单测 5 项通过.
- Isolated Xvfb GUI: 工具条显示 `ux-entity-card: Now the Android component` 进度；离线待处理项目显示“已完成 · 待我处理 1”，点击侧栏 Bot 后置顶消失.
- `npm test`: 566 passed / 1 pre-existing unrelated `fleetOneClick` failure.

## [1.6.1] - 2026-12-04

### Fixed
- **已完成/待我处理头像**: 侧栏“已完成 · 待我处理”条目和 Hark 项目页的“已完成 · 待处理”/项目列表统一复用现有 `BotAvatar`，不再用单独绘制的文件夹图标；工作中项目沿用头像组件的 working 状态.

## [1.6.0] - 2026-12-04

### Added
- **对话输入草稿缓存**: 主窗口 Composer 按 Bot/会话缓存临时输入；切换 Bot、切换 Hark 项目以及重启后都会恢复，发送后清空。协作空间 RoomView 也按房间缓存草稿.
- **悬浮任务详情与跳转**: 悬浮任务行使用 Bot 头像展示当前 narration/思考进展；任务名显示为 `[项目] Bot 名`，点击任务会打开主窗口并定位到对应 Bot/项目.

### Changed
- **悬浮头像尺寸**: 使用小尺寸 Bot 头像，仅保留轻微上下浮动，避免大块头像和闪烁.

### Validation
- Desktop: 草稿切换/重载、悬浮任务点击定位在隔离进程中实测通过.

## [1.5.0] - 2026-12-04

### Added
- **Wayland 置顶任务悬浮窗**: 通过 KWin 脚本设置 `keepAbove` 与屏幕右上角位置，展示所有进行中/已完成的 Hark 任务和忙碌 Bot；点击悬浮窗回到工作区.
- **系统托盘常驻**: 桌面端启动后在 KDE 状态托盘注册 BotArk 任务图标，支持显示/隐藏任务窗、打开工作区与退出.
- **UR 号池默认接入**: 本地桌面默认使用 `http://127.0.0.1:28540/sub/ur-pool.yaml`，启动时同步可用节点.
- **代理空闲回收**: 无空闲节点时回收 7 天未对话账号的代理槽位，原账号切回直连.

### Fixed
- **良心云节点误用**: 硬阻断 `lxyun.xyz` / `7770006.xyz` / `7770008.xyz` / `777078.xyz` 及相关 IP，导入、同步、分配与启动清理均跳过，避免并发连接限制拖垮整网.

### Validation
- Desktop: `npm run typecheck` 通过；`npm test` 559 passed / 1 pre-existing unrelated failure.
- Packaged Linux AppImage isolated launch: UR pool `135 / 135`；KWin 窗口状态 `keepAbove=true`、`skipTaskbar=true`、`320x440`；点击悬浮窗可回到主工作区.

## [1.4.0] - 2026-11-29

### Added
- **待我处理侧栏入口**: 侧栏顶部显示待我处理数量与前三条, 点击直达对应 bot 的项目; 每个 Hark bot 行显示待处理数量; 已读状态本地跟踪, 不依赖服务端 unread 字段.
- **号池分组选择**: 一键同步 Hark 号池时可指定目标分组, 默认仍按实测额度自动分组.

## [1.3.2] - 2026-11-29

### Added
- **额度刷新倒计时**: 侧栏账号行显示距离额度刷新还有多久, 日额度精确到小时, 月额度显示日期, 月额度用完时标已用完并给出下次刷新日.

## [1.3.1] - 2026-11-29

### Fixed
- **额度进度条**: 改为按已用比例填充的进度条, 不再是一条满宽色块.
- **额度计算**: 已过重置时间的样本不再参与计算, 避免月结或日结后仍显示旧百分比导致误判颜色.
- **注册通道提示**: 网关无法判定时不再显示注册通道不可用, 只有明确失败才拦截一键扩容.

## [1.3.0] - 2026-11-29

### Added
- **侧栏额度指示**: 左侧账号列表每行底部新增 2px 可用性细条, 按剩余额度五档着色, 低于 20% 显示百分比, 低于 5% 标不可用, 悬停显示今日与本月剩余及重置时间.

## [1.2.0] - 2026-11-29

### Added
- **扩容档位选择**: Hark 扩容面板支持选择新增 Pro1(8M) 或 Pro2(16M); Pro1 走直接注册, 不再要求邀请人.
- **待我处理置顶**: Hark 项目页顶部新增待我处理区块, 未读与已完成未读的项目置顶并显示数量.
- **额度状态与刷新时间**: 额度页显示百分比与 K/M 短格式, 区分月额度用完与今日额度用完, 并显示两类额度的下次重置时间, 同时本地缓存上次结果.

### Changed
- **页面缓存**: 常驻热 WebContentsView 从 1 个提升到 12 个, 空闲休眠从 90 秒延长到 30 分钟, 切换标签页时最多 10 个页面的图片不再重新加载.

## [1.0.0] - 2026-11-27

### Added
- **协作空间（Rooms）**: 新增房间数据模型、持久化、成员队列、@mention、`[FINAL]`/`[HANDOFF]` 协议、管理员调度、房间导出与完整的 Rooms 侧栏/房间/成员/设置界面。
- **Workspace MCP**: 新增共享 Workspace 文件工具、MCP/stdio/SSE/streamable-http hub、目录绑定、敏感路径拦截和人工审批；Composer 与房间 Inspector 均接入 Workspace 工具面板。
- **Hark Workspace Portal**: Hark 可通过本机门户访问工作区；127.0.0.1 绑定、随机 token、敏感路径拦截、写操作审批、空闲自动关闭。
- **Hark 浏览器预览**: Hark 对话内展示浏览器截图/预览卡片，并新增只读 `browserPreview` RPC；不改动 Hark 消息路由、项目状态机和发送幂等逻辑。
- **代理可用性/延迟测速**: 新增代理探测、出口 IP/地区解析与 Muse 设置页延迟测试。
- **v0.12 精选能力**: WebContentsView detached LRU（90 秒、最多 1 个 warm view）、共享对话 HTML/Markdown 页面、管理员派发入口。

### Changed
- **Android 同源渲染器**: Android APK 继续打包同一份 Linux renderer bundle；本次重新构建并在 Android 模拟器完成安装、启动和空账号首页 smoke，Android 资源与协议未改动。
- **Hark 房间保护**: Hark 账号允许 busy 状态参与房间轮次；Hark 已接受但暂无文字时显示“仍在执行”提示；Hark coordinator 在 UI、状态层和持久化 reconcile 三处禁止。

### Fixed
- **盲审阻断项**: 修复管理员 UI 缺失、WebView LRU attach 误销毁目标、敏感路径 symlink 绕过、Portal dispose 生命周期问题，并补充对应测试。

### Validation
- Desktop: 57 个测试文件 / 343 个用例通过；`npm run typecheck`、`npm run build` 通过。
- Android: Gradle debug 构建通过（21 个 JVM 单元测试），x86_64 模拟器安装并启动无崩溃；arm64 release APK 重新构建。
- 独立盲审：第二轮独立 reviewer 通过，无新增阻断项。

## [0.12.0] - 2026-11-25

### Added
- **Hark live working status**: the Linux desktop now keeps the Hark conversation sync stream open for the active project and renders the real narration (for example `检查服务连接状态。`) in the chat status bubble, chat header and sidebar, instead of only the generic `正在工作…`. The same watch is restored automatically when a Hark project chat is resumed after a relaunch.
- **Android reuses the Linux renderer**: the phone workspace now runs the same React renderer bundle as the Linux desktop inside a WebView. A single-column mobile shell reuses the existing bot list, message bubbles, markdown, tool cards, approvals, Hark project page and animated `GrokBotMark` avatars; a native JS bridge supplies pairing, sync, Hark/Hermes direct sessions and proxy state. Native Compose keeps only onboarding, QR pairing, sync settings and dialogs.
- **Hark multi-project mode on Android**: the shared Hark project page now has full phone support for multiple projects: recency ordering, a dedicated working section, unread/completed/not-started badges, project search, create/open/delete with native confirmation, cached-status fallback, live status polling, active-project title in the chat header and automatic resume only when exactly one project is working. Native create/delete operations mirror the project list back into the phone snapshot so a later state push cannot resurrect or drop a project. Dedicated tests cover multi-project parsing and recency ordering, cached versus live status, and the single-working-project auto-open rule.
- **Quota usage dashboard (Linux + Android)**: a new shared `额度统计` page charts locally sampled quota data as a multi-series line chart and a Codex/Magpie-style **53-week calendar heatmap**. The calendar is Monday-first, colours each day by its highest sampled quota usage (five levels, empty days left blank), supports horizontal scrolling on phones and shows a per-day tooltip. It collects Muse subscription/top-up usage, Hark daily/pool token meters, and Dot 5-hour/weekly rate limits where the running shell exposes them, persists up to 400 days in local storage, supports 7/14/30-day trend ranges, per-series legend toggles and history clearing. The page is reachable from the desktop sidebar, command palette, and the mobile home header; Android's native Hark bridge now exposes `/billing/summary` for the same view. Shared aggregation, calendar bucketing and provider parsers have dedicated tests.
- **Animated Android bot avatars**: the native fallback avatar now renders the full 26-shape, 11-colour `BotMark` character (gradient body, blinking eyes, working bob and orbit dots) instead of a static platform icon, matching the desktop `GrokBotMark` defaults for every bot.

### Fixed
- **Hark multi-account live monitoring**: every signed-in Hark account keeps a 30s background status watcher; up to 10 opened/working accounts are promoted to a 5s live pool and pinned there until their task completes. Switching away no longer stops the previous account's watcher, and Android now runs one independent poll loop per Hark account with at least 10 concurrent requests instead of waiting on four-account batches.
- **Hark working status dropped**: Hark sends narration as `{ line, lineArgs, visible, working, … }` objects; the previous parser only accepted strings, so real status lines were silently discarded. Both snapshot and incremental patches are now normalized, and status-only patches no longer erase the last visible line.
- **Android avatar placeholder dash**: Hark bots are stored with the placeholder emoji `-`; the native avatar used to draw that hyphen as text. The emoji branch is gone, so every bot shows its generated character and the working animation again.
- **Android agent interaction parity**: message sending, stop, new session, inline approvals, Hark project browsing and artifact downloads now go through the native bridge instead of the divergent Compose chat state machine.
- **Android post-pairing white screen**: the shared mobile shell now anchors to the real WebView bounds instead of `100vh`/`100dvh`; Android WebView can report those units as `0px`, which previously collapsed the workspace and left a blank screen after QR pairing.

## [0.11.0] - 2026-11-24

### Added
- **Android grouped bot list**: desktop groups and their collapsed state now survive QR/offline sync; group headers show bot counts and can be collapsed locally without changing the desktop sidebar.
- **Portable proxy nodes**: verified vless URIs are delivered natively to the phone, while desktop-local HTTP/SOCKS nodes are exposed through authenticated LAN SOCKS relay listeners; proxy credentials travel inside the one-time QR AES payload or the encrypted offline bundle and are stored in Android Keystore.
- **Android multi-protocol proxy + unused-node preference**: the bundled mihomo core accepts vless, HTTP and SOCKS5 nodes from sync/subscriptions, and the proxy group uses a fallback health check over an unused-first ordering to auto-select a working node.
- **Hark project list, working shortcuts and delete**: desktop and Android now show Hark projects in a recency-first list, surface every `working` project as a quick-switch entry, and allow deleting stuck project conversations from either client.
- **Native Android Hark direct mode**: the phone can list projects, read and send messages, poll working/unread status, delete projects and load Hark images directly against `app.hark.com` after QR sync; the desktop no longer needs to stay online for Hark.
- **Hark project state badges**: each project now distinguishes `working`, `unread`, `completed` and `not started`, so an idle project no longer looks identical whether it has never received a task or has just finished one.
- **Resume last Hark conversation**: an opt-in (default on) setting restores the last project chat on first open; with no history it opens the single working project, or the project page with a working list when several are active.

### Fixed
- **Hark false "已送达但没有回复"**: a still-working Hark project is no longer marked as an unanswered send after the reply poll times out; completion is re-detected from the status monitor and the full reply is reloaded when Hark finishes.
- **Hark status sync**: working/unread statuses now reach the Android project list continuously instead of only after the desktop project page is opened.
- **Android working state**: the phone bot list now receives adapter activity, so a running bot shows the pulsing working indicator and activity text instead of looking idle.
- **QR Hark session import**: pairing now carries Hark better-auth cookies (AES-256-GCM under the one-time QR key) so a paired phone can operate Hark directly without the desktop bridge.
- **App-only proxy kernel**: the phone now runs the bundled mihomo core as a local mixed-port proxy (`127.0.0.1:17890`) instead of a phone-wide VPN, so no routing loop or other-app leakage; all desktop proxy nodes (including assigned ones) are offered to the phone.
- **Mobile sync port stability**: the desktop sync server now uses a port outside mihomo's 18800-19999 proxy range, preventing a random fallback port that broke reconnects after desktop restart.
- **Android VPN LAN bridge**: when the phone proxy is enabled, private LAN/Tailscale addresses now bypass mihomo, so the authenticated desktop bridge is not routed through a remote proxy.
- **Hark images on Android**: Hark project image artifacts are downloaded through the desktop Hark session and sent to the phone as data URLs, so phone image bubbles no longer depend on `harkatt://` paths.

### Changed
- **Mobile sync pairing payload**: pairing and `.botark-sync` exports now optionally carry encrypted proxy nodes; older clients ignore the extra field.

## [0.10.3] - 2026-11-24

### Added
- **Hark project workspace**: Hark bots now open a project page first, listing the main conversation and every project, with search, a one-click "New project" composer, and native chat scoped to the selected project conversation.
- **Hark working-state avatar**: Hark conversation status is polled continuously; whenever any project is `working`, the account turns busy and the character avatar shows its working/loading state.
- **Linux completion notification**: when a Hark project leaves `working`, a Linux desktop notification ("Hark 已完成") names the project and opens it on click.

### Changed
- **Hark send routing**: outgoing messages use the selected project conversation id, while the main conversation keeps its server-side refresh and stale-id fallback.

## [0.10.2] - 2026-11-22

### Added
- **Per-account one-click proxy reassignment**: an "Assign an unused available proxy" button on the single-account proxy card probes the pool, drops dead nodes and binds one free, working proxy to that account immediately (with pool bookkeeping and hot-swapped session/WSS transport).

## [0.6.0] - 2026-11-18

### Changed
- **Rebranded to BotArk**: Official project, repository (`HengXin666/botark`), macOS signed & notarized `.dmg`/`.zip`, and Windows NSIS installer renamed to **BotArk** — with automatic local `userData` migration so existing accounts and sessions carry over seamlessly.
- **Flagship Documentation Overhaul**: Upgraded all 16 localized READMEs with visual Bento workflow galleries, inline platform icons, streamlined quick-start guides, and updated `1280×640` social preview cards.

## [0.5.1] - 2026-11-17

### Changed
- **Redesigned Flagship 3D App Icon ("The Living Nexus")**: Brand-new macOS continuous-curvature squircle `.icns` (10-layer Retina iconset) and Windows `1024×1024` installer icon crafted with dark anodized titanium, four refractive dichroic glass petals, and a sculpted 3D ceramic Bot core.
- **Refreshed Brand Assets & Documentation**: Updated README brand emblem, `1280×640` GitHub social preview card, 16-language README guides, and repository community health templates.

## [0.5.0] - 2026-11-16

### Added
- **Official Apple Developer ID Signed & Notarized macOS Builds**: Both `arm64` (Apple Silicon) and `x64` (Intel) `.dmg` & `.zip` installers open directly without Gatekeeper warnings and support 1-click in-app updates.
- **Grok Bot 1-Account → Multi-Bot Sidebar Sync**: Signing into or importing a single Grok Bot account automatically populates every agent and group room under that account as an individual Bot in the left sidebar. Create new bots on an existing account without re-authenticating.
- **Zero-Bounce Grok Sign-In & Universal Credential Import**: Keeps OAuth popups (Google, X, Apple, GitHub) inside the login partition, blocks external deep-link app hijacking, honors OS system proxies (e.g. Clash / Surge), supports **1-click default browser authorization**, and imports Access Tokens, Cookies, JSON, or API Keys directly.
- **Tailored Right-Side Workbench (`⌘I`)**: Product-specific panels for **Grok Bot**, **ChatGPT Dot**, **Meta Muse**, and **Hark** covering sessions, subagent tasks, memories, skills, schedules, cloud sandboxes, and file libraries.
- **Full-Screen Interactive Quick Guide**: Step-by-step visual walkthrough of the three-column layout, account import entry points, and right-side workbench.

## [0.4.0] - 2026-11-09

### Added
- Multi-platform workspace uniting **Meta Muse**, **Grok Bot**, **Hark**, and **ChatGPT Dot** in one Electron + React desktop client.
- Per-account isolated partitions, Keychain-encrypted token storage, and 1-to-1 HTTP / SOCKS5 proxy pool routing.
- Streaming chat with tool-call traces, interactive approvals, document canvas, and animated `GrokBotMark` avatars.
