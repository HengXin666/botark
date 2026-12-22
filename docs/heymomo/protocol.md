# Hey Momo 协议参考

2026-12-21 实测。基址 https://hey-momo.com/api，认证只用浏览器 Cookie：momo_session + neo_session（两者同值）。Cookie 只在主进程持有。

## beta gate (2026-12-22)

- GET /api/me 返回 betaGate (期望 false) 与 beta ({cohort:'beta-1'})。betaGate:true 时网页停在 "Hey Momo is in beta" 页, setup 可能显示 error。
- POST /api/beta/gate/join {"client":"web"} -> 200, betaGate 消失, setup 转 ready (若之前卡 setting_up/error 会立即重算)。
- 否则不 join 的账号会被移除。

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

6 个测试账号 2026-12-21 均卡 setting_up; 2026-12-22 在 POST /api/beta/gate/join 后全部 setup ready, beta cohort beta-1。hxloli520 (loli69) 与 llh282000500 的 SSE 聊天实测拿到 Momo 回复; botark UI (xvfb 隔离) 建 Bot → 粘贴 Cookie → 发消息拿到真实回复 (天气那轮: 新加坡大雨 25°C)。