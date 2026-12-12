"use client";

import Link from "next/link";
import { use, useState } from "react";
import { postJson, useJson } from "@/components/hooks";
import { Badge, Button, Card, Empty, ErrorNote, humanize, REVENUE_LABEL, RevenueBadge, Spinner, TagChips, type Tag } from "@/components/ui";

type Detail = {
  business: {
    id: string;
    name: string;
    address: string | null;
    city: string | null;
    region: string | null;
    postcode: string | null;
    websiteUrl: string | null;
    phone: string | null;
    primaryCategory: string | null;
    naics: string | null;
    brand: string | null;
    isChain: boolean;
    isMine: boolean;
    status: string;
    profileTier: string;
    googlePlaceId: string | null;
    lastSeenAt: string | null;
    coordsSource: string;
  };
  profile: {
    summary: string;
    offerings: string[];
    customerSegments: string[];
    priceTier: number | null;
    businessModel: string | null;
    channels: string[];
    strengths: string[];
    complaints: string[];
    signals: { hiring: boolean; expanding: boolean; recentNews: string[] };
    employeeMin: number | null;
    employeeMax: number | null;
    ownership: string | null;
    yearFounded: number | null;
    revenue: { kind: string; amountUsd?: number | null; year?: number | null; band?: string | null; confidence?: string | null; rationale?: string | null; evidenceIds: string[] };
    revenueBand: string | null;
    revenueKind: string;
    model: string;
    enrichedAt: string;
    ownerEdited: boolean;
  } | null;
  tags: Tag[];
  evidence: Array<{ id: string; url: string; title: string | null; kind: string; publishedDate: string | null; content: string }>;
  sources: Array<{ source: string; sourceId: string; fetchedAt: string }>;
  provenance: Record<string, string>;
  jobs: Array<{ id: string; type: string; status: string; error: string | null }>;
  googleEnabled: boolean;
};

const SOURCE_LABEL: Record<string, string> = { overture: "Overture", osm: "OpenStreetMap", google: "Google", tavily_web: "Web (Tavily)", user: "You" };

export default function BusinessView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const d = useJson<Detail>(`/api/businesses/${id}`, { pollMs: 5_000 });
  const [msg, setMsg] = useState<string | null>(null);
  if (!d.data) return d.error ? <ErrorNote>{d.error}</ErrorNote> : <Spinner label="Loading…" />;
  const { business: b, profile: p, tags, evidence, sources, provenance, jobs } = d.data;
  const busy = jobs.some((j) => j.status === "queued" || j.status === "running");
  const blocked = jobs.find((j) => j.status === "blocked");
  const evById = new Map(evidence.map((e) => [e.id, e]));

  async function enrich(mode: "deep" | "refresh") {
    try {
      await postJson(`/api/businesses/${id}/enrich`, { mode });
      setMsg(mode === "deep" ? "Building the web profile (≈5 Tavily credits)…" : "Checking the website for changes…");
      void d.reload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">{b.name}</h1>
            {b.isMine && <Badge tone="blue">your business</Badge>}
            {b.isChain && <Badge>chain{b.brand ? `: ${b.brand}` : ""}</Badge>}
            {b.status !== "active" && <Badge tone="red">{humanize(b.status)}</Badge>}
          </div>
          <p className="text-sm text-zinc-600">
            {[b.address, b.city, b.region, b.postcode].filter(Boolean).join(", ")}
            {b.primaryCategory && <> · {humanize(b.primaryCategory)}</>}
            {b.naics && <> · NAICS {b.naics}</>}
          </p>
          <p className="mt-1 flex flex-wrap gap-3 text-sm">
            {b.websiteUrl && <a href={b.websiteUrl} target="_blank" rel="noreferrer" className="text-sky-700 hover:underline">{b.websiteUrl.replace(/^https?:\/\//, "")}</a>}
            {b.phone && <span className="text-zinc-600">{b.phone}</span>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {busy && <Spinner label="working…" />}
          {p ? (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => enrich("refresh")} title="Re-reads the web; Claude re-runs only if the website changed (≈5 Tavily credits)">
                Refresh profile
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => enrich("deep")} title="Rebuild from scratch, even if nothing changed">
                Rebuild
              </Button>
            </>
          ) : (
            <Button disabled={busy} onClick={() => enrich("deep")} title="≈5 Tavily credits and a few cents of Claude">
              Build web profile
            </Button>
          )}
        </div>
      </div>
      {msg && <div className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">{msg}</div>}
      {blocked && <ErrorNote>{blocked.error}</ErrorNote>}
      {jobs.filter((j) => j.status === "error").map((j) => <ErrorNote key={j.id}>{j.error}</ErrorNote>)}

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          {p ? (
            <Card title="Profile" action={<span className="text-xs text-zinc-500">{p.model} · {new Date(p.enrichedAt).toLocaleDateString()}</span>}>
              <p className="text-sm text-zinc-800">{p.summary}</p>
              <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <Field label="Offerings"><TagChips tags={tags} facets={["offering"]} max={40} /></Field>
                <Field label="Customers"><TagChips tags={tags} facets={["segment"]} max={30} /></Field>
                <Field label="Channels"><TagChips tags={tags} facets={["channel"]} max={20} /></Field>
                <Field label="Attributes"><TagChips tags={tags} facets={["attribute"]} max={30} /></Field>
                <Field label="Price">{p.priceTier ? "$".repeat(p.priceTier) : "unknown"}</Field>
                <Field label="Business model">{humanize(p.businessModel)}</Field>
                <Field label="Employees">{p.employeeMin != null ? (p.employeeMax && p.employeeMax !== p.employeeMin ? `${p.employeeMin}–${p.employeeMax}` : String(p.employeeMin)) : "unknown"}</Field>
                <Field label="Ownership">{humanize(p.ownership)}{p.yearFounded ? ` · since ${p.yearFounded}` : ""}</Field>
              </dl>
              {(p.strengths.length > 0 || p.complaints.length > 0) && (
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <List title="Praised for" items={p.strengths} />
                  <List title="Complaints" items={p.complaints} empty="None found in the evidence" />
                </div>
              )}
              {(p.signals.hiring || p.signals.expanding || p.signals.recentNews.length > 0) && (
                <div className="mt-4">
                  <div className="mb-1 flex gap-1">
                    {p.signals.hiring && <Badge tone="green">hiring</Badge>}
                    {p.signals.expanding && <Badge tone="green">expanding</Badge>}
                  </div>
                  <List title="Recent" items={p.signals.recentNews} />
                </div>
              )}
            </Card>
          ) : (
            <Card title="Profile">
              <p className="text-sm text-zinc-600">Only map data so far. Build a web profile to get offerings, customers, pricing and a revenue estimate.</p>
              <div className="mt-3"><TagChips tags={tags} /></div>
            </Card>
          )}

          <Card title={`Evidence (${evidence.length})`}>
            {evidence.length === 0 ? (
              <Empty>No web evidence yet.</Empty>
            ) : (
              <ul className="space-y-3">
                {evidence.map((e) => (
                  <li key={e.id} id={`ev-${e.id}`} className="text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge>{e.kind}</Badge>
                      <a href={e.url} target="_blank" rel="noreferrer" className="font-medium text-sky-700 hover:underline">
                        {e.title || e.url}
                      </a>
                      {e.publishedDate && <span className="text-xs text-zinc-500">{e.publishedDate.slice(0, 10)}</span>}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs text-zinc-600">{e.content}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <aside className="space-y-4">
          <Card title="Revenue">
            {p ? (
              <div className="space-y-2 text-sm">
                <RevenueBadge band={p.revenueBand} kind={p.revenueKind} />
                {p.revenue.kind === "reported" && p.revenue.amountUsd && (
                  <p className="font-medium">${(p.revenue.amountUsd / 1e6).toFixed(1)}M{p.revenue.year ? ` (${p.revenue.year})` : ""}</p>
                )}
                {p.revenue.kind === "estimated" && p.revenue.band && (
                  <p className="text-zinc-700">{REVENUE_LABEL[p.revenue.band]}, {p.revenue.confidence} confidence</p>
                )}
                {p.revenue.rationale && <p className="text-xs text-zinc-600">{p.revenue.rationale}</p>}
                {p.revenue.evidenceIds.length > 0 && (
                  <ul className="text-xs">
                    {p.revenue.evidenceIds.map((eid) => {
                      const e = evById.get(eid);
                      return e ? (
                        <li key={eid}><a href={e.url} target="_blank" rel="noreferrer" className="text-sky-700 hover:underline">{e.title || e.url}</a></li>
                      ) : null;
                    })}
                  </ul>
                )}
              </div>
            ) : (
              <p className="text-sm text-zinc-500">Unknown until the web profile is built.</p>
            )}
          </Card>
          {b.googlePlaceId && d.data.googleEnabled && <GoogleLive id={id} />}
          <Card title="Sources">
            <ul className="space-y-1 text-sm">
              {sources.map((s) => (
                <li key={`${s.source}:${s.sourceId}`} className="flex justify-between gap-2">
                  <span>{SOURCE_LABEL[s.source] ?? s.source}</span>
                  <span className="text-xs text-zinc-500">{new Date(s.fetchedAt).toLocaleDateString()}</span>
                </li>
              ))}
            </ul>
            <details className="mt-3 text-xs text-zinc-600">
              <summary className="cursor-pointer">Which source each field came from</summary>
              <ul className="mt-1 space-y-0.5">
                {Object.entries(provenance).map(([f, s]) => (
                  <li key={f}>{f}: {SOURCE_LABEL[s] ?? s}</li>
                ))}
              </ul>
            </details>
            {b.lastSeenAt && <p className="mt-2 text-xs text-zinc-500">Last seen in a source: {new Date(b.lastSeenAt).toLocaleDateString()}</p>}
          </Card>
          <Link href={`/analyses/new?base=${b.isMine ? b.id : ""}&with=${b.isMine ? "" : b.id}`} className="block text-sm text-sky-700 hover:underline">
            {b.isMine ? "Run an analysis for this business →" : "Explore opportunities with this business →"}
          </Link>
        </aside>
      </div>
    </div>
  );
}

function GoogleLive({ id }: { id: string }) {
  const g = useJson<{ place: { rating: number | null; userRatingCount: number | null; googleMapsUri: string | null; businessStatus: string | null } | null }>(
    `/api/businesses/${id}/google`,
  );
  if (!g.data?.place) return null;
  const p = g.data.place;
  return (
    <Card title="On Google">
      <div className="text-sm">
        {p.rating != null && (
          <p>
            <span className="font-semibold">{p.rating.toFixed(1)}</span> ★ · {p.userRatingCount?.toLocaleString()} reviews
          </p>
        )}
        {p.businessStatus && p.businessStatus !== "OPERATIONAL" && <Badge tone="red">{humanize(p.businessStatus.toLowerCase())}</Badge>}
        {p.googleMapsUri && (
          <a href={p.googleMapsUri} target="_blank" rel="noreferrer" className="mt-1 block text-sky-700 hover:underline">Open in Google Maps</a>
        )}
        <p className="mt-2 text-[11px] text-zinc-400">Live from Google, not stored</p>
      </div>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}

function List({ title, items, empty }: { title: string; items: string[]; empty?: string }) {
  return (
    <div>
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">{title}</div>
      {items.length ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm text-zinc-700">{items.map((s) => <li key={s}>{s}</li>)}</ul>
      ) : (
        <p className="mt-1 text-sm text-zinc-500">{empty ?? "—"}</p>
      )}
    </div>
  );
}
