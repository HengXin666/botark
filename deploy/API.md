# BotArk REST API v1

This is the stable HTTP API for external clients (including the mobile app).
It runs on the same port as the Web UI, behind SafeLine / HTTPS.

Machine-readable OpenAPI 3.0 spec: [openapi.json](openapi.json). Import it into
Postman, Apifox, Insomnia or Swagger UI to generate a client.

## Authentication

All endpoints except `GET /api/v1/health` require a bearer key:

```http
Authorization: Bearer bk_...
```

The admin signs in to the Web UI with the site password, then opens
**设置与账号 → API 密钥与审计**, creates a permanent key, and copies the
full value once. The server stores only a SHA-256 hash; revoking a key in that
page invalidates it immediately, including any open SSE stream.

The key is separate from the browser site password. Treat it as an admin
credential: it can read the whole workspace and send messages through connected
accounts.

Headless deployments can also set an operator bootstrap token via
`BOTARK_API_TOKEN` or `BOTARK_API_TOKEN_FILE` (at least 16 characters). It
authenticates as the `env-bootstrap` identity alongside managed keys and is
meant for local direct access from the host itself, e.g. when neither a
managed-key plaintext nor the site password is available on the machine.
It is disabled unless explicitly configured; prefer the file form with
`0600` permissions.

If a browser-based client is hosted on another origin, set
`BOTARK_API_CORS_ORIGIN` to that exact origin. Native mobile apps do not need
CORS.

## Base URL

```text
https://your-domain.example.com/api/v1
```

### Desktop app (local only)

The desktop app (AppImage, not `--web`) serves the same `/api/v1/*` routes,
including the `GET /api/v1/events` SSE stream, on the loopback interface only:

```text
http://127.0.0.1:29179/api/v1
```

No web UI, password login or WebSocket bridge runs there. Bearer credentials:

- the local token in `<userData>/local-api-token` (Linux default
  `~/.config/botark/local-api-token`, or `$BOTARK_DATA_DIR/local-api-token`),
  generated with mode `0600` on first start and kept across restarts; it
  authenticates as `desktop-local-token`. Delete the file and restart to rotate it;
- managed `bk_` keys created in the desktop's own **API 密钥与审计** page
  (`<userData>/api-keys.json`);
- `BOTARK_API_TOKEN` / `BOTARK_API_TOKEN_FILE`, as in web mode.

`BOTARK_DESKTOP_API_PORT` changes the port (`0` = any free port, printed in the
log); `BOTARK_DESKTOP_API=0` turns it off. A busy port only logs a warning; the
desktop keeps running without the API. Requests whose `Host` header is not
`127.0.0.1`/`localhost` are refused (421). `POST /api/v1/workspace/metadata`
is not available in desktop mode (the desktop UI owns groups and bot names).
Calls run the same main-process handlers the desktop UI uses, as if the
desktop window had sent them.

## Workspace and accounts

### `GET /api/v1/health`

Public. Returns API status, version and which runtime serves it (`mode`:
`web` or `desktop`).

```json
{"ok":true,"app":"botark","api":"v1","mode":"desktop","version":"1.13.33","auth":"bearer"}
```

With a valid bearer it also returns `node`, cheap account-replication and
workspace facts for spotting a desync between nodes:

```json
{"node":{"role":"replica","nodeId":"…","primaryNodeId":"…","accountHead":412,
 "pushedSeq":410,"pulledSeq":412,"connected":true,"lastSyncAt":1767300000000,
 "groupsRev":37,"snapshotAtMs":1767300001000}}
```

`role` is `primary` (web/VPS), `replica` (desktop syncing to a primary) or
`off`; `primaryNodeId` is the primary's node id this replica last synced with.

### `GET /api/v1/workspace`

Returns the workspace snapshot mirrored from the Web UI: groups, bots,
accounts, recent messages and approvals. The snapshot is persisted under
`/data`, so it survives a Web UI being closed or a server restart after the
first sync.

### `GET /api/v1/workspace/groups`

Only the sidebar group tree and its revision, without bots or messages:
`{"ok":true,"groupsRev":12,"groups":[{"id":"grp_pro1","name":"Pro1","parentId":"grp_projects","order":0}]}`.
Desktop auto sync reads it first and skips the full pull when `groupsRev` has
not moved.

### `POST /api/v1/workspace/metadata`

Admin-only metadata patch used to align a remote BotArk with the local desktop
workspace without copying credentials or messages. It updates sidebar groups,
bot display names and each bot's group assignment; bots are matched by the
active account handle, so the same Hark account can have a different local bot
id on each instance. The patch is persisted under `/data`, so a browser that
opens later applies it automatically.

```json
{
  "groups": [{"id":"grp_pro1","name":"Pro1","collapsed":false}],
  "bots": [{"matchHandle":"me@example.com","name":"HX-CF-D","groupId":"grp_pro1"}],
  "removeEmptyGroups": true
}
```

Groups may carry `parentId` (`null` clears it) and `order` (sort key among
siblings). Send the `groupsRev` you read as `baseRev`; when another writer
changed the tree since, the patch is refused with `409 stale_rev`, and the
writer should read again, merge, and retry.

### `GET /api/v1/events`

Server-Sent Events stream for live updates. Authenticate with the same bearer
key, or with a short-lived ticket. The stream starts with a `snapshot` event,
followed by events such as `message_delta`, `message`, `typing`, `status` and
`approvals`. Every event has an `id:` field; send `Last-Event-ID` to replay up
to five minutes of events after a reconnect. A `: ping` comment is sent every
20 seconds. Revoking the key closes open streams immediately.

`message_delta.text` is incremental text; append it to the current message and
reload the settled message after the matching `message` event.

Hark projects add two live event kinds (relayed straight from Hark's sync stream,
not only folded into the coalesced snapshot):

- `activity`: what the agent is doing right now in one project, e.g. thinking,
  searching or calling a tool. `busy:false` (no `text`) means the turn ended and
  the status line should be cleared. Repeats are dropped.

  ```json
  {"type":"activity","accountId":"acc_...","projectId":"5dc4...","conversationId":"5dc4...","busy":true,"text":"Searching the web","at":1790000000000}
  ```

- `message_delta` with `projectId` and `full:true`: the streaming reply of a
  Hark project. Here `text` is the **full text so far** (replace, do not append);
  `tools` lists tool calls (`running` / `completed` / `errored`); `done:true` is
  the last delta of that reply.

  ```json
  {"type":"message_delta","accountId":"acc_...","projectId":"5dc4...","messageId":"hark_...","text":"Hello wor","full":true,"done":false,"tools":[{"id":"t1","name":"web_search","status":"running"}],"seq":42}
  ```

Activity is emitted for a project while a reply sent through this API is being
watched, and for the project named in `POST /api/v1/accounts/:accountId/watch`.

```bash
curl -N -H "Authorization: Bearer $BOTARK_API_KEY" \
  https://your-domain.example.com/api/v1/events
```

Browser `EventSource` cannot set an Authorization header. Request a one-time
ticket first; it is valid for 60 seconds:

```http
POST /api/v1/events/ticket
Authorization: Bearer bk_...
```

```json
{"ok":true,"ticket":"tk_...","expiresAt":1790000060000}
```

Then connect with `GET /api/v1/events?ticket=tk_...`. Add the AIOA origin to
`BOTARK_API_CORS_ORIGIN` (comma-separated values are supported); preflight
allows `Authorization` and `Last-Event-ID`.

While a stream is open (connected for at least 2 seconds and still writable),
the gateway skips webhook deliveries for the accounts it covers: the page that
holds the stream already receives those events, so the callback is not needed.
A stream covers every account by default; `?accounts=acc_a,acc_b` narrows it
(the stream content is not filtered). Skipped deliveries are kept in the
delivery log with status `skipped_live`, and `GET /api/v1/webhooks` reports
`skippedLive` (count since start) and `skipWhenLive`. Set
`BOTARK_WEBHOOK_SKIP_WHEN_LIVE=0` to always deliver.

### Webhooks

Register a callback for completed replies and for the run lifecycle of a send.
The callback URL must be HTTPS and a key may own at most ten callbacks.

Events: `message.completed` (default when `events` is omitted), `run.started`
and `run.failed`. Any other value is rejected with `400 invalid_events`. A
callback only receives the events listed in its own `events`, so a callback
registered with `["message.completed"]` (or without `events`) never receives the
run events.

| Method and path | Request | Response |
| --- | --- | --- |
| `POST /api/v1/webhooks` | `{url, events?:["message.completed","run.started","run.failed"], secret?}` | `{id,url,events,secret,createdAt}`; `secret` is returned only on creation |
| `GET /api/v1/webhooks` | - | `{webhooks:[{id,url,events,createdAt,lastDeliveryAt?,lastStatus?}],skippedLive,skipWhenLive}` without secrets |
| `PATCH /api/v1/webhooks/{id}` | `{url?,events?,rotateSecret?:true}` | Updated fields; `secret` is returned only when rotated |
| `DELETE /api/v1/webhooks/{id}` | - | `{ok:true}` |
| `POST /api/v1/webhooks/{id}/ping` | - | Delivers `webhook.ping` and returns the status code and duration |

Each delivery is a `POST` with `X-Webhook-Id`, `X-Webhook-Event`,
`X-Webhook-Delivery`, `X-Webhook-Timestamp` (seconds) and
`X-Webhook-Signature: sha256=HMAC-SHA256(secret, timestamp + "." + raw body)`.
A receiver should reject a timestamp more than five minutes old. Delivery is
at-least-once; deduplicate by `X-Webhook-Delivery`. Non-2xx responses are
retried after 1m, 5m, 30m, 2h and 6h, and abandoned after 24 hours. A callback
that keeps failing for three days is disabled. During secret rotation the
header contains both signatures, comma-separated, for 24 hours.

`message.completed` body:

```json
{
  "id": "evt_...",
  "type": "message.completed",
  "createdAt": 1790000000000,
  "botId": "bot1",
  "accountId": "a1",
  "projectId": "p1",
  "messageId": "m-reply",
  "replyTo": "m-sent",
  "status": "done",
  "error": null,
  "preview": "回复正文前 200 字",
  "toolCalls": 3,
  "final": false
}
```

One event per assistant reply of the turn, not only the first: after the first
reply settles BotArk keeps watching the conversation and posts
`message.completed` (same `replyTo`, `final: false`) as soon as each later
reply settles. When the turn ends (the next user message, Hark no longer working
on the conversation, 30 minutes without a new reply, or a 2 hour cap) it posts one
more `message.completed` with `final: true`, `preview: ""` and `messageId`
set to the last reply. Receivers that ignore `final` see one extra event for the
last reply; deduplicate by `messageId`. The watching runs on BotArk, so the
receiver no longer has to poll for later replies.

`run.started` body, posted once per `replyTo` (the `messageId` the send endpoint
returned) when the first upstream fragment of that run reaches BotArk: the
agent's first thinking step, tool call or reply text. It is never posted on
completion alone; when no live fragment was seen it is posted just before the
first `message.completed` of the run. `at` is when BotArk saw the fragment (ms).

```json
{
  "id": "evt_...",
  "type": "run.started",
  "createdAt": 1790000000000,
  "botId": "bot1",
  "accountId": "a1",
  "projectId": "p1",
  "replyTo": "m-sent",
  "at": 1790000000000
}
```

`run.failed` body, posted as soon as BotArk gives up on a send it already
accepted (HTTP 200) because upstream failed before the run produced anything:

```json
{
  "id": "evt_...",
  "type": "run.failed",
  "createdAt": 1790000000000,
  "botId": "bot1",
  "accountId": "a1",
  "projectId": "p1",
  "replyTo": "m-sent",
  "reason": "quota_limit",
  "error": "Usage limit reached",
  "quota": { "used": 100000, "total": 100000, "resetAt": 1790006400000 }
}
```

`reason` is one of:

- `upstream_unreachable`: the connection to Hark failed (network, proxy, the
  account's egress IP refused; Hark answers that with 403), either three reply
  polls in a row or a whole 45 second sync window without a single answer.
- `quota_limit`: Hark ended the job as `cost_capped` or reported a usage /
  quota limit. `quota` is the exhausted Hark token meter (`used`, `total`,
  `resetAt` in ms or `null`) when the billing summary answers within 3 seconds;
  otherwise it is omitted.
- `auth`: Hark answered 401 (signed out / session expired), or a non-egress 403.
- `other`: anything else (for example a Hark job that ended as `failed`).

A run gets at most one of `run.started` / `run.failed`: after `run.failed`
there is no `run.started` for that `replyTo`, and a failure after the run
started is reported only as `message.completed` with `status: "error"`.
`run.failed` is followed by the usual `message.completed` (`status: "error"`)
for the same `replyTo`. A send that fails before BotArk accepts it gets an HTTP
error from the send endpoint and no webhook. Ordering between events is not
guaranteed under retries; use `replyTo` and `createdAt`.

Per successful run a callback subscribed to all three events receives
`run.started` + one `message.completed` per reply + the `final` marker (usually
3 deliveries); a failed run receives `run.failed` + one `message.completed`.

Send endpoints accept `notify:false` to skip every callback (all events) for
one message.

### `GET /api/v1/accounts`

```json
{
  "ok": true,
  "accounts": [
    {
      "id": "acc_hark_xxx",
      "platformId": "hark",
      "displayName": "Work Hark",
      "handle": "me@example.com",
      "status": "online",
      "botId": "bot_acc_hark_xxx"
    }
  ]
}
```

### `POST /api/v1/accounts/import`

Push a freshly registered Hark account from a registration machine. The
session is written into the server-side Chromium partition and remembered as a
remote import; the token is never returned or written to the audit log.

```bash
curl -X POST -H "Authorization: Bearer $BOTARK_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"new@example.com","sessionToken":"<__Secure-hark.session_token>"}' \
  https://your-domain.example.com/api/v1/accounts/import
```

```json
{"ok":true,"account":{"accountId":"acc_hark_new_example_com","email":"new@example.com","displayName":"new@example.com","importedAt":1790000000000}}
```

### `GET /api/v1/accounts/imports`

Lists accounts pushed through the import endpoint (metadata only, no tokens).
The Web UI materialises a Hark bot for each one on its next load.

### `POST /api/v1/accounts/muse-import`

Push a freshly registered Muse credential from the Muse registration service.
The service sends the Muse cookies (at least `hatch_sess`) and the local inbox
link; BotArk writes the cookies into the account's Chromium partition and
materialises a Muse bot on the next Web UI load. Secrets are never echoed.

```bash
curl -X POST -H "Authorization: Bearer $BOTARK_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"new@example.com","inboxUrl":"http://127.0.0.1:28550/inbox/...?token=...","cookies":[...]}' \
  https://your-domain.example.com/api/v1/accounts/muse-import
```

```json
{"ok":true,"account":{"accountId":"acc_muse_new_example_com","email":"new@example.com","displayName":"new_example_com","status":"waitlist","importedAt":1790000000000}}
```

### `GET /api/v1/accounts/muse-imports`

Lists accounts pushed through the Muse import endpoint (metadata only).

### `GET /api/v1/bots`

Returns bots with `activeAccountId`, `activeSessionId`, `activeSessionTitle`,
`activeSessionKind` and Hark project metadata when available.

### `GET /api/v1/bots/:botId`

Returns one bot plus its recent local messages.

### `GET /api/v1/bots/:botId/messages?limit=50`

Recent messages from the synced workspace (default 50, max 200). Add
`before=<messageId>` to read the page older than that message; the response
carries `hasMore` and `nextBefore` (the id to pass next, or `null`).

### `GET /api/v1/chat-log?from=&to=&accountId=&limit=&cursor=`

All accounts' chat history in a time range, from the local 7-day cache
(`chat-log.jsonl` in userData, `0600`). Messages are stored as they sync;
on startup and hourly the server backfills recent Hark/Loai history, and
records older than 7 days are pruned. Same bearer auth as every endpoint.

- `from` / `to`: ISO time or millisecond timestamp, both optional.
- `accountId` (or `accounts=a,b`), `botId`, `platformId`: optional filters.
- `limit`: 1-1000, default 200. `order=asc|desc`, default `asc`.
- Response: `{ ok, retentionDays, total, count, hasMore, nextCursor, messages }`;
  pass `nextCursor` back as `cursor` for the next page. Each message carries
  `id, accountId, platformId, botId, botName, groupId, groupName, sessionId,
  sessionTitle, role, text, createdAt` (ms) and optional `tools` / `media`.

`GET /api/v1/chat-log/stats` returns `{ total, retentionDays, oldestAt,
newestAt, accounts }` (per-account counts). `POST /api/v1/chat-log/backfill`
pulls recent platform history into the cache now and returns counts only.

## Hark projects and messages

### `GET /api/v1/accounts/:accountId/projects`

Returns the Hark main conversation and projects. For a Loai account it
returns the Loai session list in the same `projects` shape (archived
sessions filtered out, most recently updated first); creating a project
starts a new Loai session, and the project messages endpoint returns the
Loai session history.

### `POST /api/v1/accounts/:accountId/projects`

Create a Hark project.

```json
{"title":"Release planning"}
```

### `POST /api/v1/accounts/:accountId/watch`

Follow one Hark project's live activity (thinking / tool calls) on the event
stream. Body: `{"projectId":"..."}`; without `projectId` the project currently
working is watched. One project per account is watched at a time; a new call
replaces the previous one. Activity arrives as `activity` events.

```json
{"ok":true,"accountId":"acc_...","projectId":"5dc4...","watching":true}
```

### `GET /api/v1/accounts/:accountId/projects/:projectId/messages?limit=50`

Reads the live Hark transcript for that project through the main-process Hark
client. This works without a browser tab being open.

Without `before` it returns the newest `limit` messages. The response also has
`hasMore` and `nextBefore`: pass `nextBefore` back as `before=<cursor>` to read
the next older page (Hark's `/messages/history`), until `hasMore` is `false`
and `nextBefore` is `null`. The cursor is opaque; an invalid one returns 400
`invalid_before`.

```json
{"ok":true,"accountId":"acc_1","projectId":"conv_1","messages":[...],"hasMore":true,"nextBefore":"eyJpZCI6..."}
```

### `POST /api/v1/accounts/:accountId/projects/:projectId/messages`

Send a Hark message to a specific account and project.

```json
{"text":"Give me the project status"}
```

Images can ride along in an optional `media` array; each item is uploaded to
the project as a Hark attachment and sent with the message. Only `image/*`,
at most 9 items, each at most 10MB of decoded bytes; `text` may be empty when
`media` is present, but not both. Any violation returns `400` (`text_required`,
`media_not_image`, `too_many_media`, `media_too_large`, `invalid_media`).
Clients that never send `media` are unaffected.

```json
{"text":"What is in this screenshot?","media":[{"name":"shot.png","mimeType":"image/png","data":"<base64>"}]}
```

Response:

```json
{
  "ok": true,
  "accepted": true,
  "accountId": "acc_hark_xxx",
  "projectId": "project_123",
  "messageId": "msg_456",
  "idempotencyKey": "..."
}
```

Poll the project messages endpoint to read the reply.

### `GET /api/v1/accounts/:accountId/artifacts?ref=...`

Download a file attached to a Hark message (`media` / `artifacts`). Hark
accounts only (`501 platform_not_supported` otherwise). `ref` is the reference
exactly as it appears in the message, URL-encoded:

- `harkatt://<s3 key>` / `harkfile://<key>`: Hark internal references, resolved
  through Hark's presign / `/files/download` endpoints
- a relative key such as `outputs/report.pdf`, or a path such as `/api/files/...`
  (resolved against `https://app.hark.com`)
- an `https` URL on `hark.com` / `*.hark.com`, or a presigned object-storage URL
  (`*.s3*.amazonaws.com` / `*.r2.cloudflarestorage.com` carrying
  `X-Amz-Signature`)
- this API's own `/api/v1/accounts/:accountId/artifacts?ref=...` URL for the
  same account (unwrapped)

Anything else (other hosts, `http:`, other schemes, `..` segments, control
characters, more than 1024 characters) is rejected with `400 invalid_ref`
before any request is made, so the endpoint is not a general URL proxy.

On success the response is `200` with the raw bytes, the file's
`Content-Type` (for example `image/png`), `Content-Length`,
`Content-Disposition: inline; filename*=UTF-8''...` and
`X-Content-Type-Options: nosniff`. A file that cannot be resolved, has expired
or is not visible to this account returns `404 artifact_not_found`.

```bash
curl -H "Authorization: Bearer $BOTARK_API_KEY" -o chart.png \
  "https://your-domain.example.com/api/v1/accounts/acc_hark_xxx/artifacts?ref=harkatt%3A%2F%2Fusers%2Fu1%2Fchart.png"
```

### `POST /api/v1/bots/:botId/messages`

Convenience endpoint for a bot. It uses the bot's active account and active
project/session when `projectId` is omitted.

```json
{"text":"Continue","projectId":"project_123"}
```

Accepts the same optional `media` array and limits as the project endpoint.
When the bot has no active project, the main conversation is resolved first
and the images are uploaded into it.

Loai bots are supported too: the send ensures the Loai session first
(`409 loai_signed_out` when not signed in), then runs `chat.stream` in the
background. The response carries `accepted`, `messageId`, `projectId` and
`sessionId`; the reply arrives over SSE / webhook complete with `replyTo`
set to that `messageId`. `projectId` may carry a Loai session id.

### `POST /api/v1/accounts/:accountId/connect`

Connect a Loai account session headlessly (creates the account web session
without waiting for the Web UI startup queue). Returns `signedIn`, `ready`,
`phase`, `phaseDetail` and `pendingApprovals`. Other platforms return
`501 platform_not_supported`.

## Quota

### `GET /api/v1/accounts/:accountId/quota`

Returns the provider's quota response:

- **Hark**: `/billing/summary` (daily and pool token meters), works headlessly
- **Muse**: `refreshQuota` snapshot; requires an active Web UI session
- **Dot**: `rateLimits` (5-hour and weekly percentages)
- **Antigravity**: model list with `remainingFraction` and reset time
- **Grok / Hermes**: `501 quota_not_supported`

### `GET /api/v1/quota`

Returns quota results for every account in the workspace. Individual platform
errors are returned per account instead of failing the whole request.

## Token usage

Each key records request count and prompt/completion/total token counters.
Hark's send response does not always expose exact usage, so the server falls
back to a conservative text-length estimate and marks it with `≈` in Settings.
Exact usage is used automatically when the platform returns `usage` fields.

## Errors

```json
{"ok":false,"error":{"code":"unauthorized","message":"API 密钥无效或已失效"}}
```

Common codes:

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `invalid_ref` | Artifact reference is missing, malformed or not a Hark file |
| 401 | `unauthorized` | Missing/invalid bearer token |
| 404 | `account_not_found` / `bot_not_found` / `artifact_not_found` | Resource does not exist (or the artifact expired) |
| 501 | `platform_not_supported` | Endpoint not implemented for that platform |
| 503 | `workspace_not_synced` | Open the Web UI once so the workspace snapshot exists |
| 503 | `api_disabled` | The managed API-key store is unavailable |
| 503 | `quota_requires_web_ui` | Muse quota needs an active Web UI session |

## Current scope

- REST v1 is Hark-first for project/message operations.
- Workspace, account, bot and quota reads cover all platforms represented in
  the synced workspace.
- Live push is available over SSE at `/api/v1/events`; polling remains
  available as a fallback.
- Multi-account is supported by passing the target `accountId` explicitly.
