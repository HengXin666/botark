import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HarkMainEvent } from "@shared/ipc";

const hoisted = vi.hoisted(() => {
  const listeners = new Set<(event: HarkMainEvent) => void>();
  const state = {
    emit: (event: HarkMainEvent) =>
      listeners.forEach((listener) => listener(event)),
    listeners,
  };
  const rpc = async (req: { op: string }) => ({
    ok: true,
    status: 200,
    data: { op: req.op },
  });
  const hark = {
    onEvent: (listener: (event: HarkMainEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    rpc,
    authStatus: async () => ({
      signedIn: true,
      handle: "b@example.com",
      displayName: "b",
    }),
  };
  const noop = (): void => undefined;
  const g = globalThis as Record<string, unknown>;
  g.window = {
    electron: { hark },
    addEventListener: noop,
    removeEventListener: noop,
  };
  g.document = {
    addEventListener: noop,
    removeEventListener: noop,
    visibilityState: "visible",
  };
  return state;
});

import { adapterRegistry } from "@adapters/registry";
import { createHarkAdapter } from "@adapters/hark/HarkAdapter";
import { useBotStore } from "@/store/botStore";
import { startAdapterBridge } from "./adapterBridge";

function bot(id: string, account: string, session: string) {
  return {
    id,
    name: id,
    emoji: "-",
    description: "",
    platformId: "hark" as const,
    groupId: "g",
    accountIds: [account],
    activeAccountId: account,
    activeSessionId: session,
    harkProjectsOpen: false,
    memory: [],
    notes: "",
    createdAt: 1,
    unread: 0,
  };
}

function account(id: string) {
  return {
    id,
    platformId: "hark" as const,
    displayName: id,
    handle: `${id}@example.com`,
    status: "online" as const,
  };
}

function patch(messageId: string, text: string): HarkMainEvent {
  return {
    type: "conversationPatch",
    accountId: "acc-b",
    conversationId: "conv-b",
    sessionId: "conv-b",
    messageId,
    text,
  } as HarkMainEvent;
}

let stop: () => void = () => undefined;

beforeAll(async () => {
  useBotStore.setState({
    groups: [{ id: "g", name: "g" }],
    bots: [bot("bot-a", "acc-a", "conv-a"), bot("bot-b", "acc-b", "conv-b")],
    accounts: { "acc-a": account("acc-a"), "acc-b": account("acc-b") },
    messages: {
      "bot-a": [],
      "bot-b": [
        {
          id: "hark_m1",
          botId: "bot-b",
          accountId: "acc-b",
          role: "bot",
          text: "step 1",
          createdAt: 1,
        },
      ],
    },
    selectedBotId: "bot-a",
    connectAccount: async () => undefined,
  } as never);
  if (!adapterRegistry.has("hark"))
    adapterRegistry.register(createHarkAdapter());
  stop = startAdapterBridge();
  await adapterRegistry.require("hark").connect("acc-b");
});

afterAll(() => stop());

describe("background Hark session", () => {
  it("is already current on the first render after switching to it", () => {
    expect(hoisted.listeners.size).toBeGreaterThan(0);
    hoisted.emit(patch("hark_m1", "step 1\nstep 2"));
    hoisted.emit(patch("hark_m2", "final answer"));

    useBotStore.getState().selectBot("bot-b");

    const shown = useBotStore
      .getState()
      .messages["bot-b"]?.map((m) => [m.id, m.text]);
    expect(useBotStore.getState().selectedBotId).toBe("bot-b");
    expect(shown).toEqual([
      ["hark_m1", "step 1\nstep 2"],
      ["hark_m2", "final answer"],
    ]);
  });
});
