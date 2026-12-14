/** Live count of work running on each Hark account, pushed from the main process */
export interface HarkAccountConcurrency {
  accountId: string;
  /** Conversations Hark reports as working */
  running: number;
  /** Work items (subagents, tools) in flight in the conversation BotArk follows live */
  activeWork: number;
  /** True while a watcher keeps this value current; false means it is the last value seen */
  live: boolean;
  updatedAt: number;
}

export interface HarkConcurrencyEvent {
  type: "concurrency";
  accounts: HarkAccountConcurrency[];
}

export type HarkConcurrencyMap = Record<string, HarkAccountConcurrency>;

/** Apply pushed changes; returns the same map when nothing changed so subscribers do not rerender. */
export function mergeConcurrency(
  map: HarkConcurrencyMap,
  changes: HarkAccountConcurrency[],
): HarkConcurrencyMap {
  let next: HarkConcurrencyMap | null = null;
  for (const change of changes) {
    const current = (next ?? map)[change.accountId];
    if (current && current.updatedAt > change.updatedAt) continue;
    if (
      current &&
      current.running === change.running &&
      current.activeWork === change.activeWork &&
      current.live === change.live
    ) {
      continue;
    }
    next ??= { ...map };
    next[change.accountId] = change;
  }
  return next ?? map;
}

export interface ConcurrencyRow {
  accountId: string;
  name: string;
  running: number;
  activeWork: number;
  /** live: pushed now; stale: last value seen; unwatched: BotArk has not followed this account yet */
  state: "live" | "stale" | "unwatched";
  updatedAt?: number;
}

export interface ConcurrencySummary {
  running: number;
  activeWork: number;
  busyAccounts: number;
  liveAccounts: number;
  rows: ConcurrencyRow[];
}

/** One row per Hark account, busiest first, then live, then by name */
export function summarizeConcurrency(
  accounts: Array<{ id: string; name: string }>,
  map: HarkConcurrencyMap,
): ConcurrencySummary {
  const rows: ConcurrencyRow[] = accounts.map(({ id, name }) => {
    const entry = map[id];
    if (!entry)
      return {
        accountId: id,
        name,
        running: 0,
        activeWork: 0,
        state: "unwatched",
      };
    return {
      accountId: id,
      name,
      running: entry.running,
      activeWork: entry.activeWork,
      state: entry.live ? "live" : "stale",
      updatedAt: entry.updatedAt,
    };
  });
  const rank = { live: 0, stale: 1, unwatched: 2 };
  rows.sort(
    (left, right) =>
      right.running - left.running ||
      right.activeWork - left.activeWork ||
      rank[left.state] - rank[right.state] ||
      left.name.localeCompare(right.name),
  );
  let running = 0;
  let activeWork = 0;
  let busyAccounts = 0;
  let liveAccounts = 0;
  for (const row of rows) {
    running += row.running;
    activeWork += row.activeWork;
    if (row.running > 0 || row.activeWork > 0) busyAccounts += 1;
    if (row.state === "live") liveAccounts += 1;
  }
  return { running, activeWork, busyAccounts, liveAccounts, rows };
}
