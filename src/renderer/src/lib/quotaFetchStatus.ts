/** Outcome of the latest quota read per account, so the UI can tell a fresh value from a last-known one. */
export interface QuotaFetchStatus {
  at: number;
  ok: boolean;
  error?: string;
}

const STORAGE_KEY = "bothub:quota-fetch:v1";
const CHANGE_EVENT = "bothub:quota-fetch-changed";
let memory: Record<string, QuotaFetchStatus> = {};

function readStorage(): Record<string, QuotaFetchStatus> {
  if (typeof window === "undefined" || !window.localStorage) return memory;
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(STORAGE_KEY) ?? "{}",
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, QuotaFetchStatus>)
      : {};
  } catch {
    return memory;
  }
}

export function loadQuotaFetchStatus(): Record<string, QuotaFetchStatus> {
  return readStorage();
}

export function recordQuotaFetchStatus(
  updates: Record<string, QuotaFetchStatus>,
): Record<string, QuotaFetchStatus> {
  const next = { ...readStorage(), ...updates };
  memory = next;
  if (typeof window === "undefined") return next;
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* best effort; memory keeps this session usable */
  }
  window.dispatchEvent?.(new CustomEvent(CHANGE_EVENT, { detail: next }));
  return next;
}

export function subscribeQuotaFetchStatus(
  listener: (status: Record<string, QuotaFetchStatus>) => void,
): () => void {
  if (typeof window === "undefined" || !window.addEventListener)
    return () => undefined;
  const handler = (event: Event): void => {
    const detail = (event as CustomEvent<Record<string, QuotaFetchStatus>>)
      .detail;
    listener(detail && typeof detail === "object" ? detail : readStorage());
  };
  window.addEventListener(CHANGE_EVENT, handler);
  return () => window.removeEventListener(CHANGE_EVENT, handler);
}

function agoText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return "刚刚";
  if (min < 60) return min + " 分钟前";
  const hours = Math.floor(min / 60);
  if (hours < 24) return hours + " 小时前";
  return Math.floor(hours / 24) + " 天前";
}

// toLocaleString builds a new formatter per call, which dominates sidebar row renders
const CAPTURED_AT_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Whether the shown value is last-known (a newer read failed) and the lines that say how old it is. */
export function quotaFreshness(
  capturedAt: number,
  status: QuotaFetchStatus | undefined,
  now = Date.now(),
): { stale: boolean; lines: string[] } {
  const time = CAPTURED_AT_FORMAT.format(new Date(capturedAt));
  const lines = ["数据时间 " + time + " (" + agoText(now - capturedAt) + ")"];
  const stale = Boolean(status && !status.ok && status.at > capturedAt);
  if (stale && status) {
    lines.push(
      "最近一次刷新失败 (" +
        agoText(now - status.at) +
        (status.error ? ": " + status.error : "") +
        "), 显示的是上次成功读取的值",
    );
  }
  return { stale, lines };
}
