"use client";

import Link from "next/link";
import { useActiveBusinessId, useJson } from "@/components/hooks";
import { Badge, Button, Card, Empty, humanize, RevenueBadge, Spinner, TagChips, type Tag } from "@/components/ui";

type Usage = {
  month: { tavilyCredits: number; claudeUsd: number; googleCalls: number };
  caps: { tavilyCredits: number; claudeUsd: number; googleCalls: number };
  tavilyAccount: { plan: string; used: number; limit: number | null; paygoUsed: number } | null;
};
type AnalysisRow = { id: string; type: string; status: string; progress: { pct: number; message?: string }; createdAt: string; baseName: string };

export default function Dashboard() {
  const active = useActiveBusinessId();
  const me = useJson<{
    business: { id: string; name: string; address: string | null; city: string | null; primaryCategory: string | null };
    profile: { summary: string; revenueBand: string | null; revenueKind: string } | null;
    tags: Tag[];
    jobs: unknown[];
  }>(active ? `/api/businesses/${active}` : null, { pollMs: 10_000 });
  const usage = useJson<Usage>("/api/usage", { pollMs: 30_000 });
  const list = useJson<{ analyses: AnalysisRow[] }>("/api/analyses", { pollMs: 5_000 });
  const jobs = useJson<{ jobs: Array<{ id: string; type: string; status: string; error: string | null }> }>("/api/jobs", { pollMs: 5_000 });

  if (!active)
    return (
      <div className="mx-auto max-w-xl space-y-4 py-10 text-center">
        <h1 className="text-2xl font-semibold">Local Business Intel</h1>
        <p className="text-zinc-600">
          Real local businesses from open map data, profiled from the web with Tavily and Claude, and compared with yours.
        </p>
        <Link href="/my-business"><Button>Set up your business</Button></Link>
      </div>
    );

  const running = (jobs.data?.jobs ?? []).filter((j) => j.status !== "blocked");
  const blocked = (jobs.data?.jobs ?? []).filter((j) => j.status === "blocked");

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        <Card
          title="Your business"
          action={<Link href="/my-business" className="text-sm text-zinc-600 hover:underline">Edit →</Link>}
        >
          {me.data ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/businesses/${me.data.business.id}`} className="text-lg font-semibold hover:underline">{me.data.business.name}</Link>
                {me.data.business.primaryCategory && <Badge>{humanize(me.data.business.primaryCategory)}</Badge>}
                {me.data.profile && <RevenueBadge band={me.data.profile.revenueBand} kind={me.data.profile.revenueKind} />}
              </div>
              <p className="text-sm text-zinc-500">{[me.data.business.address, me.data.business.city].filter(Boolean).join(", ")}</p>
              {me.data.profile ? <p className="text-sm text-zinc-700">{me.data.profile.summary}</p> : <Spinner label="Building the web profile…" />}
              <TagChips tags={me.data.tags} facets={["offering", "segment"]} max={14} />
            </div>
          ) : (
            <Spinner />
          )}
        </Card>

        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { t: "competitors", label: "Competitors", d: "Who you’re up against nearby" },
            { t: "industry", label: "Industry", d: "How you compare with local peers" },
            { t: "opportunity", label: "Shared opportunities", d: "Partners who share your customers" },
          ].map((x) => (
            <Link key={x.t} href={`/analyses/new?type=${x.t}`} className="rounded-lg border border-zinc-200 bg-white p-4 hover:border-zinc-400">
              <div className="text-sm font-semibold">{x.label}</div>
              <div className="mt-1 text-xs text-zinc-600">{x.d}</div>
            </Link>
          ))}
        </div>

        <Card title="Analyses">
          {!list.data ? (
            <Spinner />
          ) : list.data.analyses.length === 0 ? (
            <Empty>No analyses yet. Start one above.</Empty>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {list.data.analyses.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                  <Link href={`/analyses/${a.id}`} className="text-sm hover:underline">
                    <span className="font-medium">{humanize(a.type)}</span> · {a.baseName}
                  </Link>
                  <span className="flex items-center gap-2 text-xs text-zinc-500">
                    {a.status === "running" || a.status === "queued" ? (
                      <Spinner label={`${a.progress.pct}%`} />
                    ) : a.status === "error" ? (
                      <Badge tone="red">error</Badge>
                    ) : (
                      <Badge tone="green">done</Badge>
                    )}
                    {new Date(a.createdAt).toLocaleDateString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <aside className="space-y-4">
        <Card title="Usage this month">
          {usage.data ? (
            <div className="space-y-3 text-sm">
              <Meter label="Tavily credits" used={usage.data.month.tavilyCredits} cap={usage.data.caps.tavilyCredits} fmt={(n) => n.toFixed(0)} />
              <Meter label="Claude" used={usage.data.month.claudeUsd} cap={usage.data.caps.claudeUsd} fmt={(n) => `$${n.toFixed(2)}`} />
              <Meter label="Google Places calls" used={usage.data.month.googleCalls} cap={usage.data.caps.googleCalls} fmt={(n) => n.toFixed(0)} />
              {usage.data.tavilyAccount && (
                <p className="text-xs text-zinc-500">
                  Tavily account ({usage.data.tavilyAccount.plan}): {usage.data.tavilyAccount.used.toLocaleString()}
                  {usage.data.tavilyAccount.limit ? ` of ${usage.data.tavilyAccount.limit.toLocaleString()}` : ""} credits used
                  {usage.data.tavilyAccount.paygoUsed ? `, ${usage.data.tavilyAccount.paygoUsed} pay-as-you-go` : ""}
                </p>
              )}
              <p className="text-xs text-zinc-500">Caps are set in .env. Actions that would pass a cap are refused.</p>
            </div>
          ) : (
            <Spinner />
          )}
        </Card>
        <Card title="Background work">
          {running.length === 0 && blocked.length === 0 ? (
            <p className="text-sm text-zinc-500">Idle.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {running.map((j) => (
                <li key={j.id} className="flex items-center justify-between">
                  <span>{humanize(j.type)}</span>
                  <span className="text-xs text-zinc-500">{j.status}</span>
                </li>
              ))}
              {blocked.map((j) => (
                <li key={j.id} className="text-xs text-red-700">{humanize(j.type)}: {j.error}</li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-zinc-400">Run by the worker (npm run dev starts it).</p>
        </Card>
      </aside>
    </div>
  );
}

function Meter({ label, used, cap, fmt }: { label: string; used: number; cap: number; fmt: (n: number) => string }) {
  const pct = Math.min(100, cap ? (used / cap) * 100 : 0);
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span className="text-zinc-600">{label}</span>
        <span className="tabular-nums text-zinc-800">{fmt(used)} / {fmt(cap)}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-zinc-100">
        <div className={`h-full ${pct > 85 ? "bg-red-500" : pct > 60 ? "bg-amber-500" : "bg-zinc-800"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
