import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { HarkAccountConcurrency } from "@shared/harkConcurrency";

const pushed = vi.hoisted(() => ({
  accounts: [] as HarkAccountConcurrency[],
  store: { accounts: {} as Record<string, unknown> },
}));
vi.mock("@/lib/harkConcurrencyStore", () => ({
  useHarkConcurrency: () =>
    Object.fromEntries(
      pushed.accounts.map((entry) => [entry.accountId, entry]),
    ),
}));

vi.mock("@/store/botStore", () => ({
  useBotStore: (select: (state: typeof pushed.store) => unknown) =>
    select(pushed.store),
}));

import { HarkConcurrencyPanel } from "./HarkConcurrencyPanel";

describe("HarkConcurrencyPanel with a 40-account mock", () => {
  it("shows totals and the accounts that are running work", () => {
    const ids = Array.from({ length: 40 }, (_, i) => `acc-${i}`);
    pushed.store = {
      accounts: Object.fromEntries(
        ids.map((id, i) => [
          id,
          {
            id,
            platformId: "hark",
            displayName: `user${i}@example.com`,
            status: "online",
          },
        ]),
      ),
    };
    pushed.accounts = ids.slice(0, 10).map((id, i) => ({
      accountId: id,
      running: i < 4 ? 2 : 0,
      activeWork: i === 0 ? 3 : 0,
      live: true,
      updatedAt: 1,
    }));
    const html = renderToStaticMarkup(createElement(HarkConcurrencyPanel));
    expect(html).toContain("实时并发");
    expect(html.replace(/<[^>]+>/g, "")).toContain(
      "运行中 8 个任务 · 子任务 3 · 工作中账号 4 · 实时跟随 10/40",
    );
    expect(html.match(/<li /g)).toHaveLength(4);
    expect(html).toContain("显示全部 40 个账号");
  });
});
