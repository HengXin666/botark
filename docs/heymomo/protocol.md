# Hey Momo 协议参考

2026-12-21 实测。基址 https://hey-momo.com/api，认证只用浏览器 Cookie：momo_session + neo_session（两者同值）。Cookie 只在主进程持有。

## 账号状态与 onboarding

- GET /api/me → {user:{id,name,email,handle}, setup:{status,detail}, onboarding:{needed,aiConsent,callsConsent,tour,examplesHidden}, tokens:{...}}
- setup.status === setting_up 时 POST /api/threads/momo/messages 返回 503 Momo is still being set up. It's almost ready.；此时 chat 不能发。403 ai-consent 是未同意 AI 条款：PUT /api/ai-consent {version:4} → 200。
- GET /api/onboarding → {revision, profile:{name,task,reply,companion,companionName,help}, completedAt, needed}
- PUT /api/onboarding {revision, profile:{name,task,reply,companion,companionName,help}, timezone, finish:true} → 200，needed:false，completedAt 落时间。signup 后 needed:true，不完成 onboarding 不算注册完成。
- GET /api/tokens → {week:{allowance,used,left,start,refreshAt}, bonus, left, out, zone, earn:{...}}

## 聊天

- GET /api/threads/momo → {id:'momo', messages:[], more, typing, activity, reactions, work, approvals, cards, rev}
- GET /api/threads/momo/events → text/event-stream；先订阅，再 POST 消息。
- POST /api/threads/momo/messages body {text} → 200 {message:{at,...}}
- POST /api/threads/momo/sides body {title} → {id}；新对话侧聊
- POST /api/threads/momo/stop body {}

SSE event: 名与 data：

- delta {text}：text 是截至目前整条回复（不是增量）；空串代表一条消息结束。
- last {thread, message:{id,thread,author,text,at}}：已保存的最终消息。author:'you' 是自己的。
- activity {activity:[{label}]}：非空 = Momo 在思考/工作中。
- ping / todos / approvals：其余事件。
- 参考实现 momo-bridge 的 src/events.mjs createReplyAssembler（delta 的 text 是累计全文）。

## BotArk 接入文件

- src/adapters/heymomo/HeyMomoAdapter.ts + src/adapters/platforms.ts / types.ts / index.ts
- src/main/heymomo/{heymomoClient.ts,heymomoIpc.ts,heymomoStore.ts}
- src/shared/heymomoIpc.ts, src/shared/bridge.ts, src/preload/index.ts, src/main/index.ts
- AddBotDialog.tsx 的 HeyMomoConnectStep（粘贴 Cookie 表单）

## 2026-12-21 的状态

6 个测试账号 setup.status 全部 setting_up（23:10 → 23:40 多次轮询无变化）; 完成 onboarding 后依然 setting_up, 发消息 503。HeyMomoAdapter 的 UI 登录/建 Bot/在线状态已走通, 真正回复等待平台侧 setup 结束。