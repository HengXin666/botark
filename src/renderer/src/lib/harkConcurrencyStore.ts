/** Per-account Hark concurrency pushed by the main process; one subscription shared by every view */
import { useSyncExternalStore } from "react";
import { getBridge } from "@/lib/bridge";
import {
  mergeConcurrency,
  type HarkAccountConcurrency,
  type HarkConcurrencyMap,
} from "@shared/harkConcurrency";

let map: HarkConcurrencyMap = {};
let stop: (() => void) | null = null;
const listeners = new Set<() => void>();

function apply(changes: HarkAccountConcurrency[]): void {
  const next = mergeConcurrency(map, changes);
  if (next === map) return;
  map = next;
  for (const notify of listeners) notify();
}

function start(): void {
  const hark = getBridge()?.hark;
  if (!hark?.onEvent || stop) return;
  stop = hark.onEvent((event) => {
    if (event.type === "concurrency") apply(event.accounts);
  });
  void hark
    .rpc({ accountId: "*", op: "concurrency" })
    .then((result) => {
      if (!result.ok) return;
      const accounts = (
        result.data as { accounts?: HarkAccountConcurrency[] } | undefined
      )?.accounts;
      if (Array.isArray(accounts)) apply(accounts);
    })
    .catch(() => undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stop) {
      stop();
      stop = null;
    }
  };
}

const snapshot = (): HarkConcurrencyMap => map;

export function useHarkConcurrency(): HarkConcurrencyMap {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
