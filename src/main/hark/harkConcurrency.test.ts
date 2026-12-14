import { afterEach, describe, expect, it } from "vitest";
import type { HarkConcurrencyEvent } from "@shared/harkConcurrency";
import {
  CONCURRENCY_PUSH_MS,
  harkConcurrencySnapshot,
  noteHarkActiveWork,
  noteHarkStatuses,
  releaseHarkConcurrency,
  resetHarkConcurrency,
  setHarkConcurrencySink,
} from "./harkConcurrency";

const ACCOUNTS = Array.from(
  { length: 40 },
  (_, i) => `acc-${String(i).padStart(2, "0")}`,
);
const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, CONCURRENCY_PUSH_MS * 2));

function statuses(working: number, idle = 2): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < working; i += 1) out[`w${i}`] = "working";
  for (let i = 0; i < idle; i += 1) out[`i${i}`] = "idle";
  return out;
}

function capture(): HarkConcurrencyEvent[] {
  const pushes: HarkConcurrencyEvent[] = [];
  setHarkConcurrencySink((event) => pushes.push(event));
  return pushes;
}

afterEach(() => {
  setHarkConcurrencySink(null);
  resetHarkConcurrency();
});

describe("Hark concurrency monitor with 40 accounts", () => {
  it("pushes one batch for a burst of status polls across 40 accounts", async () => {
    const pushes = capture();
    ACCOUNTS.forEach((id, i) => noteHarkStatuses(id, statuses(i % 4)));
    await settle();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.accounts).toHaveLength(40);
    const total = pushes[0]!.accounts.reduce(
      (sum, entry) => sum + entry.running,
      0,
    );
    expect(total).toBe(ACCOUNTS.reduce((sum, _id, i) => sum + (i % 4), 0));
  });

  it("stays silent when polls repeat the same counts and pushes only the account that changed", async () => {
    const pushes = capture();
    ACCOUNTS.forEach((id) => noteHarkStatuses(id, statuses(1)));
    await settle();
    pushes.length = 0;
    for (let round = 0; round < 3; round += 1)
      ACCOUNTS.forEach((id) => noteHarkStatuses(id, statuses(1)));
    noteHarkActiveWork("acc-07", 3);
    await settle();
    expect(pushes).toHaveLength(1);
    expect(
      pushes[0]?.accounts.map((entry) => [
        entry.accountId,
        entry.running,
        entry.activeWork,
      ]),
    ).toEqual([["acc-07", 1, 3]]);
  });

  it("keeps the last count but marks an account no longer followed as not live", async () => {
    capture();
    noteHarkStatuses("acc-01", statuses(2));
    noteHarkActiveWork("acc-01", 4);
    releaseHarkConcurrency("acc-01");
    await settle();
    expect(harkConcurrencySnapshot()).toMatchObject([
      { accountId: "acc-01", running: 2, activeWork: 0, live: false },
    ]);
  });
});
