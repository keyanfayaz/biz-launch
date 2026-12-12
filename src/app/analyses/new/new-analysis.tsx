"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useMemo, useState } from "react";
import { postJson, useActiveBusinessId, useJson } from "@/components/hooks";
import { Button, Card, Empty, ErrorNote, fmtMiles, humanize, REVENUE_LABEL, Spinner } from "@/components/ui";

type Mine = { business: { id: string; name: string; lat: number; lng: number; primaryCategory: string | null }; profile: unknown };
type Item = { id: string; name: string; distanceM: number; primaryCategory: string | null; revenueBand: string | null; revenueKind: string | null; profileTier: string; isMine: boolean };

const TYPES = [
  { v: "competitors", label: "Competitors", desc: "Who you compete with nearby, where they beat you, where you beat them." },
  { v: "industry", label: "Industry", desc: "How you compare with local peers in your industry, plus recent industry news." },
  { v: "opportunity", label: "Shared opportunities", desc: "Nearby businesses that share your customers: co-marketing, bundles, referrals." },
] as const;
const MI = 1609.344;

export default function NewAnalysis({ searchParams }: { searchParams: Promise<{ base?: string; with?: string; type?: string }> }) {
  const sp = use(searchParams);
  const router = useRouter();
  const active = useActiveBusinessId();
  const mine = useJson<{ businesses: Mine[] }>("/api/my-business");
  const [type, setType] = useState<"competitors" | "industry" | "opportunity">(
    sp.with ? "opportunity" : sp.type === "industry" || sp.type === "opportunity" ? sp.type : "competitors",
  );
  const [chosenBaseId, setBaseId] = useState<string>(sp.base || "");
  const [radiusMi, setRadiusMi] = useState(1);
  const [maxRevenue, setMaxRevenue] = useState("5to10m");
  const [includeUnknown, setIncludeUnknown] = useState(true);
  const [topN, setTopN] = useState(8);
  const [picked, setPicked] = useState<string[]>(sp.with ? [sp.with] : []);
  const [pickQ, setPickQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const list = mine.data?.businesses ?? [];
  const baseId = chosenBaseId || (active && list.some((m) => m.business.id === active) ? active : (list[0]?.business.id ?? ""));
  const base = list.find((m) => m.business.id === baseId)?.business;

  const pickUrl = useMemo(() => {
    if (!base || type !== "opportunity" || pickQ.trim().length < 2) return null;
    return `/api/businesses?lat=${base.lat}&lng=${base.lng}&radiusM=${Math.round(radiusMi * MI * 2)}&q=${encodeURIComponent(pickQ.trim())}&limit=8`;
  }, [base, type, pickQ, radiusMi]);
  const pickResults = useJson<{ items: Item[] }>(pickUrl);

  const toEnrich = type === "opportunity" && picked.length ? picked.length : topN;

  async function start() {
    if (!base) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await postJson<{ id: string }>("/api/analyses", {
        type,
        baseBusinessId: base.id,
        params: {
          radiusM: Math.round(radiusMi * MI),
          maxRevenueBand: maxRevenue || null,
          includeUnknownRevenue: includeUnknown,
          topN,
          selectedBusinessIds: type === "opportunity" && picked.length ? picked : undefined,
        },
      });
      router.push(`/analyses/${r.id}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  if (mine.data && !list.length)
    return <Empty>Set up <Link href="/my-business" className="underline">your business</Link> first.</Empty>;
  if (!mine.data) return <Spinner label="Loading…" />;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">New analysis</h1>
      <Card title="What do you want to learn?">
        <div className="grid gap-2 sm:grid-cols-3">
          {TYPES.map((t) => (
            <button
              key={t.v}
              onClick={() => setType(t.v)}
              className={`rounded-md border p-3 text-left ${type === t.v ? "border-zinc-900 bg-zinc-50" : "border-zinc-200 hover:border-zinc-400"}`}
            >
              <div className="text-sm font-medium">{t.label}</div>
              <div className="mt-1 text-xs text-zinc-600">{t.desc}</div>
            </button>
          ))}
        </div>
      </Card>

      <Card title="Options">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm">
            <span className="text-zinc-600">For</span>
            <select value={baseId} onChange={(e) => setBaseId(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5">
              {list.map((m) => <option key={m.business.id} value={m.business.id}>{m.business.name}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="text-zinc-600">Within {radiusMi} mi</span>
            <input type="range" min={0.5} max={25} step={0.5} value={radiusMi} onChange={(e) => setRadiusMi(Number(e.target.value))} className="mt-3 w-full" />
          </label>
          <label className="text-sm">
            <span className="text-zinc-600">Annual revenue</span>
            <select value={maxRevenue} onChange={(e) => setMaxRevenue(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5">
              <option value="">Any</option>
              <option value="lt1m">Under $1M</option>
              <option value="1to5m">Under $5M</option>
              <option value="5to10m">Under $10M</option>
              <option value="10to50m">Under $50M</option>
            </select>
            {maxRevenue && (
              <span className="mt-1 flex items-center gap-1.5 text-xs text-zinc-600">
                <input type="checkbox" checked={includeUnknown} onChange={(e) => setIncludeUnknown(e.target.checked)} /> include businesses whose revenue can’t be estimated
              </span>
            )}
          </label>
          {!(type === "opportunity" && picked.length) && (
            <label className="text-sm">
              <span className="text-zinc-600">Businesses to profile and compare: {topN}</span>
              <input type="range" min={3} max={20} value={topN} onChange={(e) => setTopN(Number(e.target.value))} className="mt-3 w-full" />
            </label>
          )}
        </div>

        {type === "opportunity" && (
          <div className="mt-4 border-t border-zinc-100 pt-4">
            <div className="text-sm text-zinc-600">Partners (optional: leave empty and the app suggests businesses that share your customers)</div>
            <div className="mt-2 flex flex-wrap gap-1">
              {picked.map((id) => (
                <PickedChip key={id} id={id} onRemove={() => setPicked(picked.filter((x) => x !== id))} />
              ))}
            </div>
            <input value={pickQ} onChange={(e) => setPickQ(e.target.value)} placeholder="Search nearby businesses by name" className="mt-2 w-full rounded-md border border-zinc-300 px-2 py-1.5 text-sm" />
            {pickResults.data && (
              <ul className="mt-1 divide-y divide-zinc-100 rounded-md border border-zinc-200 text-sm">
                {pickResults.data.items.filter((i) => !i.isMine).map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-2 px-2 py-1.5">
                    <span>
                      {i.name} <span className="text-xs text-zinc-500">· {humanize(i.primaryCategory)} · {fmtMiles(i.distanceM)}</span>
                    </span>
                    <Button variant="ghost" disabled={picked.includes(i.id) || picked.length >= 10} onClick={() => { setPicked([...picked, i.id]); setPickQ(""); }}>Add</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      {err && <ErrorNote>{err}</ErrorNote>}
      <div className="flex items-center justify-between">
        <p className="text-xs text-zinc-500">
          Up to {toEnrich} web {toEnrich === 1 ? "profile" : "profiles"} (≈5 Tavily credits each for ones not already profiled){type === "industry" ? ", 3 news searches" : ""}, and one Claude Opus call (≈$0.20–0.50).
        </p>
        <Button onClick={start} disabled={busy || !base}>{busy ? "Starting…" : "Run analysis"}</Button>
      </div>
    </div>
  );
}

function PickedChip({ id, onRemove }: { id: string; onRemove: () => void }) {
  const d = useJson<{ business: { name: string }; profile: { revenueBand: string | null; revenueKind: string } | null }>(`/api/businesses/${id}`);
  return (
    <span className="inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-0.5 text-xs text-white">
      {d.data?.business.name ?? "…"}
      {d.data?.profile && <span className="opacity-70"><RevenueBadgeInline band={d.data.profile.revenueBand} kind={d.data.profile.revenueKind} /></span>}
      <button onClick={onRemove} aria-label="Remove">×</button>
    </span>
  );
}

function RevenueBadgeInline({ band, kind }: { band: string | null; kind: string }) {
  return band ? <>· {REVENUE_LABEL[band]}{kind === "reported" ? "" : " est."}</> : null;
}

