import { useMemo, useState } from "react";
import { Gauge } from "lucide-react";
import { cn } from "@/lib/cn";
import { useHarkConcurrency } from "@/lib/harkConcurrencyStore";
import { useBotStore } from "@/store/botStore";
import {
  summarizeConcurrency,
  type ConcurrencyRow,
} from "@shared/harkConcurrency";

const COLLAPSED_ROWS = 12;

const STATE_TEXT: Record<ConcurrencyRow["state"], string> = {
  live: "实时",
  stale: "上次",
  unwatched: "未跟随",
};

function timeText(ts?: number): string {
  return ts
    ? new Date(ts).toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "-";
}

/** Running tasks per Hark account, pushed live for every account BotArk is following */
export function HarkConcurrencyPanel() {
  const accounts = useBotStore((s) => s.accounts);
  const concurrency = useHarkConcurrency();
  const [expanded, setExpanded] = useState(false);
  const summary = useMemo(
    () =>
      summarizeConcurrency(
        Object.values(accounts)
          .filter((account) => account.platformId === "hark")
          .map((account) => ({
            id: account.id,
            name: account.displayName || account.handle || account.id,
          })),
        concurrency,
      ),
    [accounts, concurrency],
  );
  if (summary.rows.length === 0) return null;
  const busy = summary.rows.filter(
    (row) => row.running > 0 || row.activeWork > 0,
  );
  const rows = expanded ? summary.rows : busy.slice(0, COLLAPSED_ROWS);

  return (
    <section className="rounded-2xl border border-line bg-surface p-3.5 sm:p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-[13px] font-semibold text-ink">实时并发</h2>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            运行中{" "}
            <span className="tabular-nums font-semibold text-ink">
              {summary.running}
            </span>{" "}
            个任务 · 子任务{" "}
            <span className="tabular-nums font-semibold text-ink">
              {summary.activeWork}
            </span>{" "}
            · 工作中账号{" "}
            <span className="tabular-nums font-semibold text-ink">
              {summary.busyAccounts}
            </span>{" "}
            · 实时跟随{" "}
            <span className="tabular-nums">{summary.liveAccounts}</span>/
            {summary.rows.length}
          </p>
        </div>
        <Gauge className="size-4 text-ink-muted" />
      </div>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-4 text-center text-[11.5px] text-ink-muted">
          现在没有运行中的任务
        </p>
      ) : (
        <ul className="max-h-80 divide-y divide-line overflow-y-auto">
          {rows.map((row) => (
            <li
              key={row.accountId}
              className="flex items-center gap-3 py-1.5 text-[12px]"
            >
              <span className="min-w-0 flex-1 truncate text-ink">
                {row.name}
              </span>
              <span className="w-14 text-right tabular-nums text-ink">
                {row.running} 任务
              </span>
              <span className="w-16 text-right tabular-nums text-ink-secondary">
                {row.activeWork} 子任务
              </span>
              <span
                className={cn(
                  "w-12 text-right text-[11px]",
                  row.state === "live"
                    ? "text-status-online"
                    : "text-ink-muted",
                )}
                title={
                  row.state === "unwatched"
                    ? "打开这个账号后开始实时跟随"
                    : "更新于 " + timeText(row.updatedAt)
                }
              >
                {STATE_TEXT[row.state]}
              </span>
            </li>
          ))}
        </ul>
      )}
      {summary.rows.length > busy.length && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="press mt-2 text-[11px] text-ink-secondary hover:text-ink"
        >
          {expanded
            ? "只看运行中的账号"
            : "显示全部 " + summary.rows.length + " 个账号"}
        </button>
      )}
    </section>
  );
}
