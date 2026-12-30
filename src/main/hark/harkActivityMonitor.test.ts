import { afterEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  fetch: vi.fn(),
  streams: [] as Array<ReadableStreamDefaultController<Uint8Array>>,
}));

vi.mock("./harkClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./harkClient")>()),
  preparedSessionForAccount: async () => ({ fetch: hoisted.fetch }),
}));

vi.mock("./harkProxyAuto", () => ({
  ensureHarkAutoProxy: () => undefined,
  noteHarkNetworkFailure: () => undefined,
  noteHarkNetworkSuccess: () => undefined,
}));

import {
  ACTIVITY_PUBLISH_COALESCE_MS,
  messageDigest,
  nextActivityRetryDelay,
  unwatchAllHarkActivity,
  watchHarkActivity,
  type HarkActivityUpdate,
} from "./harkActivityMonitor";

const encoder = new TextEncoder();

function openStream(): void {
  hoisted.fetch.mockImplementation(async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        hoisted.streams.push(controller);
      },
    });
    return {
      ok: true,
      status: 200,
      body,
      headers: new Headers({ "content-type": "text/event-stream" }),
    };
  });
}

function send(frame: unknown): void {
  const stream = hoisted.streams[hoisted.streams.length - 1];
  stream?.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
}

function snapshot(content: string): unknown {
  return {
    type: "snapshot",
    data: { messages: [{ id: "m1", role: "assistant", content }] },
  };
}

function contentPatch(content: string): unknown {
  return {
    type: "patches",
    data: [{ op: "message_update", id: "m1", fields: { content } }],
  };
}

const settle = (): Promise<void> =>
  new Promise((resolve) =>
    setTimeout(resolve, ACTIVITY_PUBLISH_COALESCE_MS * 3),
  );

async function connected(): Promise<void> {
  await vi.waitFor(() => expect(hoisted.streams.length).toBeGreaterThan(0));
}

afterEach(() => {
  unwatchAllHarkActivity();
  hoisted.fetch.mockReset();
  hoisted.streams.length = 0;
});

describe("background conversation watch", () => {
  it("keeps the running stream when the page is opened again, so nothing is replayed", async () => {
    openStream();
    const background: HarkActivityUpdate[] = [];
    watchHarkActivity("acc-b", "conv-b", (update) => background.push(update));
    await connected();
    send(snapshot("hello"));
    send(contentPatch("hello world"));
    await settle();
    expect(background.at(-1)?.messages?.map((m) => m.content)).toEqual([
      "hello world",
    ]);

    const reopened: HarkActivityUpdate[] = [];
    watchHarkActivity("acc-b", "conv-b", (update) => reopened.push(update));
    await settle();
    expect(hoisted.fetch).toHaveBeenCalledTimes(1);
    expect(reopened).toEqual([]);

    send(contentPatch("hello world again"));
    await settle();
    expect(reopened.map((u) => u.messages?.map((m) => m.content))).toEqual([
      ["hello world again"],
    ]);
  });

  it("delivers a burst of frames as one update carrying the final state", async () => {
    openStream();
    const updates: HarkActivityUpdate[] = [];
    watchHarkActivity("acc-b", "conv-b", (update) => updates.push(update));
    await connected();
    send(snapshot("a"));
    for (const text of ["ab", "abc", "abcd", "abcde"]) send(contentPatch(text));
    await settle();
    expect(updates).toHaveLength(1);
    expect(updates[0]?.messages?.map((m) => m.content)).toEqual(["abcde"]);
  });

  it("does not resend unchanged messages when a reconnect snapshot arrives", async () => {
    openStream();
    const updates: HarkActivityUpdate[] = [];
    watchHarkActivity("acc-b", "conv-b", (update) => updates.push(update));
    await connected();
    send(snapshot("done"));
    await settle();
    send(snapshot("done"));
    await settle();
    expect(updates).toHaveLength(1);
  });
});

describe('active work reaches the concurrency monitor', () => {
  it('reports the number of work items in flight for the followed conversation', async () => {
    const { harkConcurrencySnapshot, resetHarkConcurrency } = await import('./harkConcurrency')
    resetHarkConcurrency()
    openStream()
    watchHarkActivity('acc-c', 'conv-c', () => undefined)
    await connected()
    send({
      type: 'snapshot',
      data: {
        messages: [{ id: 'm1', role: 'assistant', content: 'x' }],
        activeWork: [
          { dispatchId: 'd1', state: 'running' },
          { dispatchId: 'd2', state: 'running' }
        ]
      }
    })
    await settle()
    expect(harkConcurrencySnapshot().find((e) => e.accountId === 'acc-c')?.activeWork).toBe(2)
  })
})

describe("messageDigest", () => {
  it("keeps a fixed-size digest instead of the message JSON", () => {
    const big = { id: "m1", role: "assistant", content: "x".repeat(200_000) } as Parameters<typeof messageDigest>[0];
    const digest = messageDigest(big);
    expect(digest.length).toBeLessThanOrEqual(28);
    expect(messageDigest({ ...big })).toBe(digest);
    expect(messageDigest({ ...big, content: big.content + "y" })).not.toBe(digest);
  });
});

describe("nextActivityRetryDelay (botark#110)", () => {
  it("redials quickly after a drop, then backs off to five minutes", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(nextActivityRetryDelay)).toEqual([
      5_000, 15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000,
    ]);
    expect(nextActivityRetryDelay(0)).toBe(5_000);
  });
});
