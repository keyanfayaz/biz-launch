"use client";

import Link from "next/link";
import { use } from "react";
import { useJson } from "@/components/hooks";
import { MAPS_KEY, MapView } from "@/components/map-view";
import { Badge, BizLink, Card, ErrorNote, fmtMiles, humanize, RevenueBadge, Spinner, TagChips, type Tag } from "@/components/ui";

type Data = {
  analysis: {
    id: string;
    type: "competitors" | "industry" | "opportunity";
    status: "queued" | "running" | "done" | "error";
    progress: { step: string; pct: number; message?: string };
    params: { radiusM: number; maxRevenueBand: string | null; includeUnknownRevenue: boolean; topN: number };
    stats: {
      overview?: string;
      candidatesInRadius?: number;
      pool?: number;
      enriched?: number;
      budgetStopped?: string | null;
      droppedInsights?: Array<{ title: string; reason: string }>;
      industryStats?: Record<string, unknown> | null;
    } | null;
    error: string | null;
    createdAt: string;
  };
  base: { id: string; name: string; lat: number; lng: number };
  matches: Array<{
    businessId: string;
    name: string;
    lat: number;
    lng: number;
    score: number;
    breakdown: Record<string, number>;
    matchType: string;
    distanceM: number;
    category: string | null;
    isChain: boolean;
    summary: string | null;
    revenueBand: string | null;
    revenueKind: string | null;
    priceTier: number | null;
    tags: Tag[];
  }>;
  insights: Array<{
    id: string;
    kind: string;
    title: string;
    summary: string;
    actions: Array<{ step: string; effort: "S" | "M" | "L"; expectedImpact: string }>;
    impact: number;
    confidence: string;
    businessIds: string[];
    evidenceIds: string[];
  }>;
  evidence: Record<string, { id: string; url: string; title: string | null; kind: string; publishedDate: string | null; businessId: string | null }>;
};

const TITLE = { competitors: "Competitor analysis", industry: "Industry analysis", opportunity: "Shared opportunities" };
const KIND_TONE: Record<string, "red" | "green" | "amber" | "blue" | "violet"> = {
  gap: "amber",
  threat: "red",
  opportunity: "green",
  partnership: "violet",
  benchmark: "blue",
};
const BREAKDOWN_LABEL: Record<string, string> = {
  industry_offerings: "industry & offerings",
  segments: "customers",
  price: "price",
  distance: "distance",
  shared_customers: "shared customers",
  different_offer: "different offer",
  shared_channels: "channels",
};

export default function AnalysisView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const d = useJson<Data>(`/api/analyses/${id}`, { pollMs: 3_000 });
  if (!d.data) return d.error ? <ErrorNote>{d.error}</ErrorNote> : <Spinner label="Loading…" />;
  const { analysis: a, base, matches, insights, evidence } = d.data;
  const running = a.status === "queued" || a.status === "running";
  const names = new Map<string, string>([[base.id, base.name], ...matches.map((m) => [m.businessId, m.name] as [string, string])]);
  const s = a.stats;

  return (
    <div className="space-y-4">
      <div>
        <div className="text-sm text-zinc-500">
          <Link href="/" className="hover:underline">Dashboard</Link> / analysis
        </div>
        <h1 className="text-2xl font-semibold">
          {TITLE[a.type]}: {base.name}
        </h1>
        <p className="text-sm text-zinc-600">
          Within {fmtMiles(a.params.radiusM)}
          {a.params.maxRevenueBand && <> · revenue at or under the {a.params.maxRevenueBand} band{a.params.includeUnknownRevenue ? " (unknown included)" : ""}</>}
          {" · "}
          {new Date(a.createdAt).toLocaleString()}
        </p>
      </div>

      {running && (
        <Card>
          <div className="flex items-center justify-between gap-4">
            <Spinner label={a.progress.message ?? humanize(a.progress.step)} />
            <span className="text-sm tabular-nums text-zinc-500">{a.progress.pct}%</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded bg-zinc-100">
            <div className="h-full bg-zinc-900 transition-all" style={{ width: `${a.progress.pct}%` }} />
          </div>
        </Card>
      )}
      {a.status === "error" && <ErrorNote>{a.error}</ErrorNote>}
      {s?.budgetStopped && <ErrorNote>Stopped building profiles: {s.budgetStopped}</ErrorNote>}

      {s?.overview && (
        <Card title="Overview">
          <p className="text-sm leading-relaxed text-zinc-800">{s.overview}</p>
          <p className="mt-2 text-xs text-zinc-500">
            {s.candidatesInRadius?.toLocaleString()} businesses in range · {s.pool?.toLocaleString()} considered · {matches.length} compared in depth
            {s.enriched ? ` · ${s.enriched} new web profiles` : ""}
            {s.droppedInsights?.length ? ` · ${s.droppedInsights.length} insight(s) dropped for lacking evidence` : ""}
          </p>
        </Card>
      )}

      {insights.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {insights.map((i) => (
            <Card key={i.id}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={KIND_TONE[i.kind]}>{i.kind}</Badge>
                  <span className="text-xs text-zinc-500">impact {"●".repeat(i.impact)}{"○".repeat(5 - i.impact)} · {i.confidence} confidence</span>
                </div>
              </div>
              <h3 className="mt-2 font-semibold">{i.title}</h3>
              <p className="mt-1 text-sm text-zinc-700">{i.summary}</p>
              {i.actions.length > 0 && (
                <ol className="mt-3 space-y-1.5 text-sm">
                  {i.actions.map((x, k) => (
                    <li key={k} className="flex gap-2">
                      <span className="mt-0.5 shrink-0 rounded bg-zinc-100 px-1 text-[11px] font-medium text-zinc-600" title="Effort: S = days, M = weeks, L = months">{x.effort}</span>
                      <span>
                        {x.step} <span className="text-zinc-500">→ {x.expectedImpact}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              <div className="mt-3 flex flex-wrap gap-1">
                {i.businessIds.filter((b) => b !== base.id).map((b) => (
                  <Link key={b} href={`/businesses/${b}`} className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700 hover:bg-zinc-200">
                    {names.get(b) ?? "business"}
                  </Link>
                ))}
              </div>
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-zinc-500">Sources ({i.evidenceIds.length})</summary>
                <ul className="mt-1 space-y-0.5">
                  {i.evidenceIds.map((e) => {
                    const ev = evidence[e];
                    return ev ? (
                      <li key={e}>
                        <a href={ev.url} target="_blank" rel="noreferrer" className="text-sky-700 hover:underline">{ev.title || ev.url}</a>
                        <span className="text-zinc-400"> · {ev.kind}{ev.businessId && names.get(ev.businessId) ? ` · ${names.get(ev.businessId)}` : ""}{ev.publishedDate ? ` · ${ev.publishedDate.slice(0, 10)}` : ""}</span>
                      </li>
                    ) : null;
                  })}
                </ul>
              </details>
            </Card>
          ))}
        </div>
      )}

      {s?.industryStats && (
        <Card title="Local industry snapshot">
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            {Object.entries(s.industryStats).map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs uppercase tracking-wide text-zinc-500">{humanize(k)}</dt>
                <dd className="mt-0.5 text-zinc-800">
                  {Array.isArray(v) ? (v.length ? v.join(", ") : "—") : typeof v === "object" && v ? Object.entries(v as Record<string, unknown>).map(([a, b]) => `${a}: ${b}`).join(", ") || "—" : String(v)}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      )}

      {MAPS_KEY && matches.length > 0 && (
        <MapView
          center={{ lat: base.lat, lng: base.lng }}
          radiusM={a.params.radiusM}
          points={[{ id: base.id, name: base.name, lat: base.lat, lng: base.lng, mine: true }, ...matches.map((m) => ({ id: m.businessId, name: m.name, lat: m.lat, lng: m.lng, deep: true }))]}
        />
      )}

      {matches.length > 0 && (
        <Card title={a.type === "opportunity" ? "Partners compared" : a.type === "industry" ? "Peers compared" : "Closest competitors"}>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="py-1.5">Business</th>
                <th className="py-1.5">Match</th>
                <th className="py-1.5 text-right">Distance</th>
                <th className="py-1.5">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {matches.map((m) => (
                <tr key={m.businessId}>
                  <td className="max-w-md py-2 pr-3 align-top">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <BizLink id={m.businessId} name={m.name} />
                      {m.isChain && <Badge>chain</Badge>}
                      <span className="text-xs text-zinc-500">{humanize(m.category)}</span>
                    </div>
                    {m.summary && <p className="mt-0.5 line-clamp-2 text-xs text-zinc-600">{m.summary}</p>}
                    <div className="mt-1"><TagChips tags={m.tags} max={6} /></div>
                  </td>
                  <td className="py-2 pr-3 align-top">
                    <div className="font-medium tabular-nums">{Math.round(m.score * 100)}</div>
                    <div className="mt-0.5 space-y-0.5">
                      {Object.entries(m.breakdown).map(([k, v]) => (
                        <div key={k} className="flex items-center gap-1.5 text-[11px] text-zinc-500" title={`${BREAKDOWN_LABEL[k] ?? k}: ${Math.round(v * 100)}`}>
                          <span className="h-1 w-12 overflow-hidden rounded bg-zinc-100"><span className="block h-full bg-zinc-500" style={{ width: `${v * 100}%` }} /></span>
                          {BREAKDOWN_LABEL[k] ?? k}
                        </div>
                      ))}
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-right align-top tabular-nums">{fmtMiles(m.distanceM)}</td>
                  <td className="py-2 align-top"><RevenueBadge band={m.revenueBand} kind={m.revenueKind} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {s?.droppedInsights && s.droppedInsights.length > 0 && (
        <details className="text-xs text-zinc-500">
          <summary className="cursor-pointer">Dropped by the grounding check ({s.droppedInsights.length})</summary>
          <ul className="mt-1 list-disc pl-4">
            {s.droppedInsights.map((x, k) => <li key={k}>{x.title}: {x.reason}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
