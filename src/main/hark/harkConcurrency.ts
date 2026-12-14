/** Folds status polls and live sync streams into one per-account concurrency map and pushes only changes */
import type {
  HarkAccountConcurrency,
  HarkConcurrencyEvent,
} from "@shared/harkConcurrency";

export const CONCURRENCY_PUSH_MS = 250;

const entries = new Map<string, HarkAccountConcurrency>();
const dirty = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let sink: ((event: HarkConcurrencyEvent) => void) | null = null;

function flush(): void {
  timer = null;
  if (dirty.size === 0) return;
  const accounts = [...dirty]
    .map((id) => entries.get(id))
    .filter((entry): entry is HarkAccountConcurrency => Boolean(entry));
  dirty.clear();
  sink?.({ type: "concurrency", accounts });
}

function update(
  accountId: string,
  patch: Partial<Omit<HarkAccountConcurrency, "accountId" | "updatedAt">>,
): void {
  const id = accountId.trim();
  if (!id) return;
  const current = entries.get(id) ?? {
    accountId: id,
    running: 0,
    activeWork: 0,
    live: false,
    updatedAt: 0,
  };
  const next = { ...current, ...patch };
  if (
    entries.has(id) &&
    next.running === current.running &&
    next.activeWork === current.activeWork &&
    next.live === current.live
  ) {
    return;
  }
  entries.set(id, { ...next, updatedAt: Date.now() });
  dirty.add(id);
  timer ??= setTimeout(flush, CONCURRENCY_PUSH_MS);
}

/** Where coalesced changes go (every renderer window) */
export function setHarkConcurrencySink(
  next: ((event: HarkConcurrencyEvent) => void) | null,
): void {
  sink = next;
}

export function noteHarkStatuses(
  accountId: string,
  statuses: Record<string, string>,
): void {
  const running = Object.values(statuses).filter(
    (status) => status === "working",
  ).length;
  update(accountId, { running, live: true });
}

export function noteHarkActiveWork(
  accountId: string,
  activeWork: number,
): void {
  update(accountId, {
    activeWork: Math.max(0, Math.trunc(activeWork)),
    live: true,
  });
}

/** The account's watchers stopped: keep the last count but mark it as no longer live */
export function releaseHarkConcurrency(accountId: string): void {
  if (!entries.has(accountId.trim())) return;
  update(accountId, { activeWork: 0, live: false });
}

export function harkConcurrencySnapshot(): HarkAccountConcurrency[] {
  return [...entries.values()];
}

export function resetHarkConcurrency(): void {
  entries.clear();
  dirty.clear();
  if (timer) clearTimeout(timer);
  timer = null;
}
