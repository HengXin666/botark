import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBotStore } from "@/store/botStore";
import { accountQuotaAvailability } from "@shared/quotaAvailability";
import {
  clearQuotaSamples,
  loadQuotaSamples,
  recordQuotaSamples,
} from "./quotaUsageHistory";
import {
  loadQuotaFetchStatus,
  quotaFreshness,
  recordQuotaFetchStatus,
} from "./quotaFetchStatus";
import { collectAndRecordQuotaUsage } from "./quotaUsageCollector";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/bridge", () => ({ getBridge: () => ({ hark: { rpc } }) }));

const DAY = 86_400_000;

function summary(dailyUsed: number) {
  const reset = new Date(Date.now() + DAY).toISOString();
  return {
    meters: {
      harkTokens: { dailyUsed, dailyLimit: 1000, dailyResetsAt: reset },
    },
  };
}

function seed(ids: string[]): void {
  useBotStore.setState({
    accounts: Object.fromEntries(
      ids.map((id) => [
        id,
        {
          id,
          platformId: "hark",
          displayName: id,
          handle: id,
          status: "online",
        },
      ]),
    ),
  } as never);
}

beforeEach(() => {
  rpc.mockReset();
  clearQuotaSamples();
  recordQuotaFetchStatus(
    Object.fromEntries(
      Object.keys(loadQuotaFetchStatus()).map((id) => [
        id,
        { at: 0, ok: true },
      ]),
    ),
  );
});

describe("quota collection", () => {
  it("shows each account as soon as it is read, without waiting for slow accounts", async () => {
    seed(["fast", "slow"]);
    let release: (value: unknown) => void = () => undefined;
    rpc.mockImplementation(({ accountId }: { accountId: string }) =>
      accountId === "fast"
        ? Promise.resolve({ ok: true, status: 200, data: summary(100) })
        : new Promise((resolve) => (release = resolve)),
    );
    const sweep = collectAndRecordQuotaUsage();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(loadQuotaSamples().map((s) => s.accountId)).toEqual(["fast"]);
    release({ ok: true, status: 200, data: summary(200) });
    await sweep;
    expect(new Set(loadQuotaSamples().map((s) => s.accountId))).toEqual(
      new Set(["fast", "slow"]),
    );
  });

  it("keeps the last-known value and marks it stale when a fresh read fails", async () => {
    seed(["acc"]);
    const earlier = Date.now() - 10 * 60_000;
    recordQuotaSamples(
      [
        {
          accountId: "acc",
          platformId: "hark",
          accountName: "acc",
          capturedAt: earlier,
          metricKey: "hark-daily",
          metricLabel: "今日额度",
          unit: "tokens",
          used: 300,
          limit: 1000,
          periodEnd: Date.now() + DAY,
        },
      ],
      earlier,
    );
    rpc.mockResolvedValue({
      ok: false,
      status: 403,
      message: "Hark 拒绝了请求 (403)",
    });
    const report = await collectAndRecordQuotaUsage();
    expect(report.failed).toBe(1);
    const quota = accountQuotaAvailability(loadQuotaSamples(), "acc");
    expect(quota?.remainingPct).toBe(70);
    const freshness = quotaFreshness(
      quota!.binding.capturedAt,
      loadQuotaFetchStatus()["acc"],
    );
    expect(freshness.stale).toBe(true);
    expect(freshness.lines.join("\n")).toContain("10 分钟前");
    expect(freshness.lines.join("\n")).toContain("403");
  });

  it("reads the stalest account first and skips accounts read recently", async () => {
    seed(["recent", "old", "never"]);
    const now = Date.now();
    recordQuotaFetchStatus({
      recent: { at: now - 60_000, ok: true },
      old: { at: now - 3_600_000, ok: true },
    });
    const order: string[] = [];
    rpc.mockImplementation(async ({ accountId }: { accountId: string }) => {
      order.push(accountId);
      return { ok: true, status: 200, data: summary(1) };
    });
    await collectAndRecordQuotaUsage(now, 4 * 60_000);
    expect(order).toEqual(["never", "old"]);
  });
});
