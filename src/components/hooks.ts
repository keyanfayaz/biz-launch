"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DEMO_BUSINESS_ID } from "@/lib/demo";

/** Fetches JSON, refetches when the URL changes, and optionally polls. */
export function useJson<T>(url: string | null, opts: { pollMs?: number } = {}) {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null }>({
    url: null,
    data: null,
    error: null,
  });
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (!url) return;
    const n = ++seq.current;
    try {
      const res = await fetch(url, { cache: "no-store" });
      const j = await res.json();
      if (n !== seq.current) return;
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setState({ url, data: j as T, error: null });
    } catch (e) {
      if (n === seq.current) setState((s) => ({ url, data: s.data, error: e instanceof Error ? e.message : String(e) }));
    }
  }, [url]);

  useEffect(() => {
    void load();
    if (!opts.pollMs) return;
    const t = setInterval(load, opts.pollMs);
    return () => clearInterval(t);
  }, [load, opts.pollMs]);

  return {
    data: url ? state.data : null,
    error: url ? state.error : null,
    /** True until the first response for the current URL arrives. */
    loading: url != null && state.url !== url,
    reload: load,
  };
}

export async function postJson<T = unknown>(url: string, body?: unknown, method = "POST"): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j as T;
}

/** Polls a job until it finishes; returns its latest state. */
export function useJob(jobId: string | null) {
  const { data } = useJson<{ job: Job }>(jobId ? `/api/jobs/${jobId}` : null, { pollMs: 2_000 });
  return data?.job ?? null;
}

export type Job = {
  id: string;
  type: string;
  status: "queued" | "running" | "done" | "error" | "blocked";
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  attempts: number;
};

// The "active" business (which of my businesses the app is working for), kept in localStorage.
// Until one is picked, the app works for Biz Launch. (New key, so earlier picks reset to Biz Launch.)
const KEY = "bizlaunch.activeBusinessId";
const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => e.key === KEY && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}
export function setActiveBusinessId(id: string | null) {
  if (id) localStorage.setItem(KEY, id);
  else localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}
export function useActiveBusinessId(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(KEY) ?? DEMO_BUSINESS_ID,
    () => DEMO_BUSINESS_ID,
  );
}
