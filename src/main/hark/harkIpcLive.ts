/** Hark IPC ops that follow a conversation live and push its changes to every window */
import { BrowserWindow } from "electron";
import {
  HARK_CHANNELS,
  type HarkRpcRequest,
  type HarkRpcResponse,
  type MuseMediaPartView,
  type MuseRichWidgetView,
  type MuseToolCallView,
} from "@shared/ipc";
import {
  isHarkReplyDone,
  watchHarkConversationSync,
  type HarkChatMessage,
} from "./harkClient";
import { touchHarkStatuses } from "./harkStatusMonitor";
import { watchHarkActivity } from "./harkActivityMonitor";
import { guessMediaMimeFromName } from "../mediaMime";
import { harkToolView } from "@shared/harkSubagents";

type Req<Op extends HarkRpcRequest["op"]> = Extract<HarkRpcRequest, { op: Op }>;

export function withHarkMedia(
  m: HarkChatMessage,
): HarkChatMessage & {
  media?: MuseMediaPartView[];
  richWidgets?: MuseRichWidgetView[];
} {
  return {
    ...m,
    media: !/^user$/i.test(m.role) ? mapHarkMedia(m) : undefined,
    richWidgets: !/^user$/i.test(m.role) ? mapHarkRichWidgets(m) : undefined,
  };
}

export function mapHarkTools(
  msg: HarkChatMessage,
): MuseToolCallView[] | undefined {
  if (!msg.toolCalls || msg.toolCalls.length === 0) return undefined;
  const context = {
    narration: msg.narration,
    lastNarration: msg.lastNarration,
    toolCount: msg.toolCalls.length,
  };
  return msg.toolCalls.map((tc) => harkToolView(tc, context));
}

export function mapHarkMedia(
  msg: HarkChatMessage,
): MuseMediaPartView[] | undefined {
  if (!msg.artifacts || msg.artifacts.length === 0) return undefined;
  const out: MuseMediaPartView[] = [];
  const seen = new Set<string>();
  for (const a of msg.artifacts) {
    const path = a.downloadUrl || (a.s3Key ? `harkatt://${a.s3Key}` : a.path);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const name =
      a.name || a.path.split(/[?#]/, 1)[0]?.split("/").pop() || "artifact";
    const mimeType = a.mimeType || guessMediaMimeFromName(name || a.path);
    const isImg =
      Boolean(mimeType && mimeType.toLowerCase().startsWith("image/")) ||
      /\.(png|jpe?g|gif|webp|svg|avif|bmp)(?:[?#].*)?$/i.test(
        name || a.path || "",
      );
    out.push({
      kind: isImg ? "image" : "file",
      path,
      name,
      mimeType,
    });
  }
  return out.length > 0 ? out : undefined;
}

export function mapHarkRichWidgets(
  msg: HarkChatMessage,
): MuseRichWidgetView[] | undefined {
  if (!msg.actions || msg.actions.length === 0) return undefined;
  return [
    {
      kind: "text_with_button",
      widgetId: `hark_act_${msg.id}`,
      text: "",
      buttons: msg.actions.map((a) => ({
        label: a.label || `Connect ${a.connector ?? ""}`,
        actionText: a.connector ? `Connect ${a.connector}` : a.label,
      })),
    },
  ];
}

export function broadcast(payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    win.webContents.send(HARK_CHANNELS.event, payload);
  }
}

export function watchConversationOp(
  req: Req<"watchConversation">,
): HarkRpcResponse {
  if (typeof req.conversationId !== "string" || !req.conversationId) {
    return { ok: false, status: 400, message: "conversationId required" };
  }
  touchHarkStatuses(req.accountId);
  watchHarkActivity(req.accountId, req.conversationId, (update) => {
    if (update.stale !== undefined) {
      // botark#110: a dropped sync stream says nothing about the turn; keep the
      // last known busy state instead of reporting the conversation idle.
      broadcast({
        type: "activity",
        accountId: req.accountId,
        conversationId: update.conversationId,
        activityCode: update.stale
          ? "sync_stale"
          : update.busy
            ? "working"
            : "idle",
        activityText: update.text ?? undefined,
        busy: update.busy,
      });
      return;
    }
    broadcast({
      type: "activity",
      accountId: req.accountId,
      conversationId: update.conversationId,
      activityCode: update.busy ? "working" : "idle",
      activityText: update.text ?? undefined,
      busy: update.busy,
    });
    const messages =
      update.messages ?? (update.message ? [update.message] : []);
    for (const message of messages) {
      if (message.role === "user") continue;
      const tools = mapHarkTools(message);
      const media = mapHarkMedia(message);
      const richWidgets = mapHarkRichWidgets(message);
      broadcast({
        type: "conversationPatch",
        accountId: req.accountId,
        conversationId: update.conversationId,
        sessionId: update.conversationId,
        messageId: `hark_${message.id}`,
        text: message.content.trim(),
        ...(tools ? { tools } : {}),
        ...(media ? { media } : {}),
        ...(richWidgets ? { richWidgets } : {}),
      });
    }
  });
  return {
    ok: true,
    data: { watching: true, conversationId: req.conversationId },
  };
}

export async function pollReplyOp(
  req: Req<"pollReply">,
): Promise<HarkRpcResponse> {
  if (typeof req.conversationId !== "string" || !req.conversationId) {
    return { ok: false, status: 400, message: "conversationId required" };
  }
  const afterIds = new Set(req.afterMessageIds ?? []);
  const watched = await watchHarkConversationSync(
    req.accountId,
    req.conversationId,
    {
      responseMessageId: req.responseMessageId,
      afterMessageIds: afterIds,
      timeoutMs: req.timeoutMs ?? 90_000,
      onUpdate: (msg, syncState) => {
        const done = isHarkReplyDone(msg);
        const text = msg.content.trim();
        const tools = mapHarkTools(msg);
        const media = mapHarkMedia(msg);
        const richWidgets = mapHarkRichWidgets(msg);
        const activePhrase =
          syncState.activityText() ||
          msg.narration?.trim() ||
          msg.thought?.trim() ||
          "";

        // A real message of this send's watch (not the placeholder for bare
        // conversation narration): tag it so the REST API can fire webhook
        // run.started on the first thinking / tool / text fragment.
        const replyTo =
          req.responseMessageId && syncState.messages.has(msg.id)
            ? req.responseMessageId
            : undefined;
        if (!done && activePhrase) {
          broadcast({
            type: "activity",
            accountId: req.accountId,
            conversationId: req.conversationId,
            activityCode: "working",
            activityText: activePhrase.slice(0, 160),
            busy: true,
            ...(replyTo ? { replyTo, messageId: `hark_${msg.id}` } : {}),
          });
        }

        if (
          !text &&
          !tools?.length &&
          !media?.length &&
          !richWidgets?.length &&
          !done
        )
          return;
        broadcast({
          type: "stream",
          accountId: req.accountId,
          conversationId: req.botId,
          sessionId: req.conversationId,
          messageId: `hark_${msg.id}`,
          text,
          done,
          ...(replyTo ? { replyTo } : {}),
          ...(tools ? { tools } : {}),
          ...(media ? { media } : {}),
          ...(richWidgets ? { richWidgets } : {}),
        });
      },
    },
  );

  const finalReply = watched.reply;
  if (
    finalReply &&
    (finalReply.content.trim() ||
      finalReply.toolCalls?.length ||
      finalReply.actions?.length ||
      finalReply.artifacts?.length)
  ) {
    const msgId = `hark_${finalReply.id}`;
    // botark#110: the message can be settled while the turn is still running
    // (a transitional "let me look at it" reply); only the message is done.
    const messageDone = isHarkReplyDone(finalReply);
    const tools = mapHarkTools(finalReply);
    const media = mapHarkMedia(finalReply);
    const richWidgets = mapHarkRichWidgets(finalReply);
    broadcast({
      type: "stream",
      accountId: req.accountId,
      conversationId: req.botId,
      sessionId: req.conversationId,
      messageId: msgId,
      text: finalReply.content.trim(),
      done: messageDone,
      ...(watched.working !== undefined ? { working: watched.working } : {}),
      ...(tools ? { tools } : {}),
      ...(media ? { media } : {}),
      ...(richWidgets ? { richWidgets } : {}),
    });
    return {
      ok: true,
      data: {
        conversationId: req.conversationId,
        messages: watched.messages,
        done: messageDone,
        // Conversation-level liveness from the sync state: REST follow-up keeps
        // the turn open while this is true instead of settling it as final.
        ...(watched.working !== undefined ? { working: watched.working } : {}),
        reply: {
          ...finalReply,
          id: msgId,
          tools,
          media,
          richWidgets,
        },
      },
    };
  }
  if (req.botId) {
    broadcast({
      type: "stream",
      accountId: req.accountId,
      conversationId: req.botId,
      sessionId: req.conversationId,
      messageId: req.responseMessageId
        ? `hark_${req.responseMessageId}`
        : "hark_timeout",
      text: "",
      done: true,
    });
  }
  return {
    ok: true,
    data: {
      conversationId: req.conversationId,
      messages: watched.messages,
      reply: null,
      timedOut: true,
      ...(watched.working !== undefined ? { working: watched.working } : {}),
      // The sync connection never answered during this window (proxy / IP / network)
      ...(watched.unreachable ? { unreachable: watched.unreachable } : {}),
    },
  };
}
