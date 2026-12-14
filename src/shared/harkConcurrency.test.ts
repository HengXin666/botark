import { describe, expect, it } from "vitest";
import {
  mergeConcurrency,
  summarizeConcurrency,
  type HarkAccountConcurrency,
} from "./harkConcurrency";

const accounts = Array.from({ length: 40 }, (_, i) => ({
  id: `acc-${i}`,
  name: `user${String(i).padStart(2, "0")}`,
}));

function entry(
  id: string,
  running: number,
  activeWork = 0,
  live = true,
  updatedAt = 1,
): HarkAccountConcurrency {
  return { accountId: id, running, activeWork, live, updatedAt };
}

describe("concurrency summary", () => {
  it("totals 40 accounts and lists the busiest first, unwatched last", () => {
    const map = mergeConcurrency(
      {},
      accounts
        .slice(0, 30)
        .map((account, i) => entry(account.id, i % 3, i % 2, i < 25)),
    );
    const summary = summarizeConcurrency(accounts, map);
    expect(summary.rows).toHaveLength(40);
    expect(summary.running).toBe(
      accounts.slice(0, 30).reduce((sum, _a, i) => sum + (i % 3), 0),
    );
    expect(summary.liveAccounts).toBe(25);
    expect(summary.rows[0]?.running).toBe(2);
    expect(
      summary.rows.slice(-10).every((row) => row.state === "unwatched"),
    ).toBe(true);
  });

  it("keeps the same map when a push repeats known values, and ignores older pushes", () => {
    const map = mergeConcurrency({}, [entry("a", 1, 0, true, 10)]);
    expect(mergeConcurrency(map, [entry("a", 1, 0, true, 11)])).toBe(map);
    expect(mergeConcurrency(map, [entry("a", 5, 0, true, 5)])).toBe(map);
    expect(
      mergeConcurrency(map, [entry("a", 2, 0, true, 12)])["a"]?.running,
    ).toBe(2);
  });
});
