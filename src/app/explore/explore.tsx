"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { postJson, useActiveBusinessId, useJson } from "@/components/hooks";
import { MAPS_KEY, MapView } from "@/components/map-view";
import { HelpersView } from "./helpers-view";
import { Badge, BizLink, Button, Card, Empty, ErrorNote, fmtMiles, humanize, RevenueBadge, Spinner, type Tag } from "@/components/ui";

type Item = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  distanceM: number;
  address: string | null;
  primaryCategory: string | null;
  websiteDomain: string | null;
  isChain: boolean;
  isMine: boolean;
  status: string;
  profileTier: "light" | "deep";
  revenueBand: string | null;
  revenueKind: string | null;
  summary: string | null;
  tags: Tag[];
};
type Area = { id: string; label: string; lat: number; lng: number; radiusM: number; lastIngest: Record<string, number> };

const MI = 1609.344;
const REVENUE = [
  { v: "", label: "Any revenue" },
  { v: "lt1m", label: "Under $1M" },
  { v: "1to5m", label: "Under $5M" },
  { v: "5to10m", label: "Under $10M" },
  { v: "10to50m", label: "Under $50M" },
];

export default function Explore() {
  const activeId = useActiveBusinessId();
  const me = useJson<{ business: { id: string; name: string; lat: number; lng: number; primaryCategory: string | null } }>(
    activeId ? `/api/businesses/${activeId}` : null,
  );
  const center = me.data ? { lat: me.data.business.lat, lng: me.data.business.lng } : null;

  const [radiusMi, setRadiusMi] = useState(1);
  const [maxRevenue, setMaxRevenue] = useState("");
  const [includeUnknown, setIncludeUnknown] = useState(true);
  const [category, setCategory] = useState("");
  const [tier, setTier] = useState("");
  const [includeChains, setIncludeChains] = useState(true);
  const [q, setQ] = useState("");
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [limit, setLimit] = useState(100);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  const [mode, setMode] = useState<"all" | "helpers">("all");

  const radiusM = Math.round(radiusMi * MI);
  const qs = useMemo(() => {
    if (!center) return null;
    const p = new URLSearchParams({
      lat: String(center.lat),
      lng: String(center.lng),
      radiusM: String(radiusM),
      includeUnknown: includeUnknown ? "1" : "0",
      includeChains: includeChains ? "1" : "0",
      limit: String(limit),
    });
    if (maxRevenue) p.set("maxRevenue", maxRevenue);
    if (category) p.set("category", category);
    if (tier) p.set("tier", tier);
    if (q.trim()) p.set("q", q.trim());
    if (tagFilter.length) p.set("tags", tagFilter.join(","));
    return p.toString();
  }, [center?.lat, center?.lng, radiusM, includeUnknown, includeChains, limit, maxRevenue, category, tier, q, tagFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useJson<{ total: number; items: Item[] }>(qs ? `/api/businesses?${qs}` : null);
  const cats = useJson<{ categories: Array<{ category: string; n: number }> }>(
    center ? `/api/categories?lat=${center.lat}&lng=${center.lng}&radiusM=${radiusM}` : null,
  );
  const areas = useJson<{ areas: Area[] }>("/api/areas");
  const jobs = useJson<{ jobs: Array<{ id: string; type: string; status: string; payload: Record<string, unknown> }> }>(
    "/api/jobs?types=deep_enrich,refresh_profile,discover_area",
    { pollMs: 4_000 },
  );

  if (!activeId) return <Empty>Set up <Link href="/my-business" className="underline">your business</Link> first: Explore is centered on it.</Empty>;
  if (!center) return me.error ? <ErrorNote>{me.error}</ErrorNote> : <Spinner label="Loading…" />;

  const enriching = new Set((jobs.data?.jobs ?? []).filter((j) => j.type !== "discover_area").map((j) => String(j.payload.businessId)));
  const discovering = (jobs.data?.jobs ?? []).filter((j) => j.type === "discover_area");
  const nearestArea = (areas.data?.areas ?? [])
    .map((a) => ({ a, d: Math.hypot(a.lat - center.lat, a.lng - center.lng) }))
    .sort((x, y) => x.d - y.d)[0]?.a;
  const areaTooSmall = nearestArea ? nearestArea.radiusM < radiusM - 50 : true;

  async function enrichSelected() {
    try {
      const r = await postJson<{ jobIds: string[] }>("/api/enrich", { ids: [...selected], mode: "deep" });
      setMsg(`Queued ${r.jobIds.length} for deep enrichment (≈${r.jobIds.length * 5} Tavily credits).`);
      setSelected(new Set());
      void jobs.reload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }

  async function refreshArea(web = false) {
    try {
      if (nearestArea && !areaTooSmall) await postJson(`/api/areas/${nearestArea.id}/refresh`, { web });
      else
        await postJson("/api/areas", {
          label: me.data!.business.name,
          lat: center!.lat,
          lng: center!.lng,
          radiusM,
          googleQueries: me.data!.business.primaryCategory ? [humanize(me.data!.business.primaryCategory)] : [],
        });
      setMsg(
        web
          ? "Re-mapping the area and searching the web for businesses the maps miss. New places appear when it finishes (about a minute)."
          : "Mapping the area. New places appear when it finishes (about a minute).",
      );
      void jobs.reload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }

  const items = list.data?.items ?? [];
  const toggle = (id: string) => {
    const s = new Set(selected);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setSelected(s);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Explore</h1>
          <p className="text-sm text-zinc-600">
            Around <span className="font-medium">{me.data!.business.name}</span>
            {list.data && <> · {list.data.total.toLocaleString()} businesses match</>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {discovering.length > 0 && <Spinner label="mapping area…" />}
          <Button variant="secondary" onClick={() => refreshArea()} title="Re-read Overture, OpenStreetMap and Google for this area (free open data)">
            {areaTooSmall ? `Map ${radiusMi} mi area` : "Refresh area"}
          </Button>
          {nearestArea && !areaTooSmall && (
            <Button
              variant="secondary"
              onClick={() => refreshArea(true)}
              disabled={discovering.length > 0}
              title="Also search the last 3 years of the web for businesses like yours that the maps miss (≈2 Tavily credits)"
            >
              Find more on the web
            </Button>
          )}
          <Button onClick={enrichSelected} disabled={!selected.size} title="≈5 Tavily credits each">
            Deep-enrich {selected.size || ""}
          </Button>
        </div>
      </div>
      {msg && <div className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">{msg}</div>}
      {areaTooSmall && nearestArea && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The mapped area is {fmtMiles(nearestArea.radiusM)} across from its center; results past that are incomplete until you map a larger area.
        </div>
      )}

      <Card>
        <div className="grid gap-3 md:grid-cols-4">
          <label className="text-sm">
            <span className="text-zinc-600">Radius: {radiusMi} mi</span>
            <input type="range" min={0.5} max={25} step={0.5} value={radiusMi} onChange={(e) => setRadiusMi(Number(e.target.value))} className="mt-2 w-full" />
          </label>
          <label className="text-sm">
            <span className="text-zinc-600">Annual revenue</span>
            <select value={maxRevenue} onChange={(e) => setMaxRevenue(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5">
              {REVENUE.map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}
            </select>
            {maxRevenue && (
              <span className="mt-1 flex items-center gap-1.5 text-xs text-zinc-600">
                <input type="checkbox" checked={includeUnknown} onChange={(e) => setIncludeUnknown(e.target.checked)} /> include unknown revenue
              </span>
            )}
          </label>
          <label className="text-sm">
            <span className="text-zinc-600">Category</span>
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5">
              <option value="">All categories</option>
              {(cats.data?.categories ?? []).map((c) => (
                <option key={c.category} value={c.category}>{humanize(c.category)} ({c.n})</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="text-zinc-600">Name</span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search names" className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5" />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4 text-sm text-zinc-700">
          <label className="flex items-center gap-1.5">
            Profile
            <select value={tier} onChange={(e) => setTier(e.target.value)} className="rounded-md border border-zinc-300 px-2 py-1">
              <option value="">Any</option>
              <option value="deep">Web profile</option>
              <option value="light">Map data only</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={includeChains} onChange={(e) => setIncludeChains(e.target.checked)} /> include chains
          </label>
          {tagFilter.length > 0 && (
            <span className="flex items-center gap-1">
              Tags:
              {tagFilter.map((t) => (
                <button key={t} onClick={() => setTagFilter(tagFilter.filter((x) => x !== t))} className="rounded bg-zinc-900 px-1.5 py-0.5 text-xs text-white">
                  {humanize(t)} ×
                </button>
              ))}
            </span>
          )}
          <span className="text-xs text-zinc-500">Click a tag in the list to filter by it.</span>
        </div>
      </Card>

      <div className="flex gap-1 rounded-lg bg-zinc-100 p-1 text-sm">
        {([["all", "All businesses"], ["helpers", "Businesses that can help you"]] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setMode(k)}
            className={`flex-1 rounded-md px-3 py-1.5 ${mode === k ? "bg-white font-medium shadow-sm" : "text-zinc-600"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "helpers" ? (
        <HelpersView businessId={me.data!.business.id} radiusM={radiusM} />
      ) : (
      <>
      {MAPS_KEY ? (
        <MapView
          center={center}
          radiusM={radiusM}
          points={items.map((i) => ({ id: i.id, name: i.name, lat: i.lat, lng: i.lng, mine: i.isMine, selected: selected.has(i.id), deep: i.profileTier === "deep" }))}
        />
      ) : (
        <p className="text-xs text-zinc-500">Add NEXT_PUBLIC_GOOGLE_MAPS_API_KEY to .env to see these on a map.</p>
      )}

      {list.error && <ErrorNote>{list.error}</ErrorNote>}
      <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
            <tr>
              <th className="w-8 px-3 py-2" />
              <th className="px-3 py-2">Business</th>
              <th className="px-3 py-2">Category</th>
              <th className="px-3 py-2 text-right">Distance</th>
              <th className="px-3 py-2">Revenue</th>
              <th className="px-3 py-2">Tags</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {items.map((i) => (
              <tr key={i.id} className={i.isMine ? "bg-sky-50/50" : undefined}>
                <td className="px-3 py-2 align-top">
                  {!i.isMine && <input type="checkbox" checked={selected.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${i.name}`} />}
                </td>
                <td className="max-w-xs px-3 py-2 align-top">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <BizLink id={i.id} name={i.name} />
                    {i.isMine && <Badge tone="blue">you</Badge>}
                    {i.isChain && <Badge>chain</Badge>}
                    {i.status === "possibly_closed" && <Badge tone="red">possibly closed</Badge>}
                    {enriching.has(i.id) && <Spinner />}
                  </div>
                  <div className="truncate text-xs text-zinc-500">{i.address ?? i.websiteDomain}</div>
                  {i.summary && <div className="mt-1 line-clamp-2 text-xs text-zinc-600">{i.summary}</div>}
                </td>
                <td className="px-3 py-2 align-top text-zinc-700">{humanize(i.primaryCategory)}</td>
                <td className="px-3 py-2 text-right align-top tabular-nums text-zinc-700">{fmtMiles(i.distanceM)}</td>
                <td className="px-3 py-2 align-top">
                  {i.profileTier === "deep" ? <RevenueBadge band={i.revenueBand} kind={i.revenueKind} /> : <span className="text-xs text-zinc-400">not profiled</span>}
                </td>
                <td className="px-3 py-2 align-top">
                  <div className="flex flex-wrap gap-1">
                    {i.tags
                      .filter((t) => ["offering", "attribute", "channel"].includes(t.facet))
                      .slice(0, 6)
                      .map((t) => (
                        <button
                          key={`${t.facet}:${t.slug}`}
                          onClick={() => !tagFilter.includes(t.slug) && setTagFilter([...tagFilter, t.slug])}
                          className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700 hover:bg-zinc-200"
                        >
                          {t.label}
                        </button>
                      ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.loading && <div className="p-3"><Spinner label="Loading…" /></div>}
        {!list.loading && items.length === 0 && <div className="p-6 text-center text-sm text-zinc-500">No businesses match these filters.</div>}
        {list.data && list.data.total > items.length && (
          <div className="border-t border-zinc-100 p-3 text-center">
            <Button variant="secondary" onClick={() => setLimit(limit + 100)}>
              Show more ({(list.data.total - items.length).toLocaleString()} left)
            </Button>
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}
