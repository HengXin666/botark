/** Shared snapshots of quota samples and fetch status for the sidebar, one subscription for every row. */
import { useSyncExternalStore } from "react";
import type { QuotaSample } from "@shared/quotaUsage";
import {
  loadQuotaSamples,
  subscribeQuotaSamples,
} from "@/lib/quotaUsageHistory";
import {
  loadQuotaFetchStatus,
  subscribeQuotaFetchStatus,
  type QuotaFetchStatus,
} from "@/lib/quotaFetchStatus";

function sharedSnapshot<T>(
  load: () => T,
  subscribe: (listener: (value: T) => void) => () => void,
) {
  let snapshot: T | null = null;
  let unsubscribe: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const get = (): T => {
    if (snapshot === null) snapshot = load();
    return snapshot;
  };
  const sub = (listener: () => void): (() => void) => {
    listeners.add(listener);
    if (!unsubscribe) {
      unsubscribe = subscribe((value) => {
        snapshot = value;
        for (const notify of listeners) notify();
      });
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };
  };
  return (): T => useSyncExternalStore(sub, get, get);
}

export const useQuotaSampleSnapshot: () => QuotaSample[] = sharedSnapshot(
  loadQuotaSamples,
  subscribeQuotaSamples,
);

export const useQuotaFetchStatusSnapshot: () => Record<
  string,
  QuotaFetchStatus
> = sharedSnapshot(loadQuotaFetchStatus, subscribeQuotaFetchStatus);
