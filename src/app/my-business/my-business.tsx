"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { postJson, setActiveBusinessId, useActiveBusinessId, useJob, useJson } from "@/components/hooks";
import { Badge, Button, Card, Empty, ErrorNote, humanize, RevenueBadge, Spinner, TagChips, type Tag } from "@/components/ui";

type PlaceOption = {
  kind: "google" | "db";
  placeId?: string;
  businessId?: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  category: string | null;
};

type Mine = {
  business: { id: string; name: string; address: string | null; city: string | null; primaryCategory: string | null; profileTier: string; lat: number; lng: number };
  profile: { summary: string; revenueBand: string | null; revenueKind: string; ownerEdited: boolean } | null;
};

const RADII = [
  { m: 805, label: "0.5 mi" },
  { m: 1609, label: "1 mi" },
  { m: 3219, label: "2 mi" },
  { m: 8047, label: "5 mi" },
];

export default function MyBusiness() {
  const active = useActiveBusinessId();
  const list = useJson<{ businesses: Mine[]; googleEnabled: boolean; setupJobs: Array<{ id: string; payload: { name: string } }> }>(
    "/api/my-business",
  );
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceOption[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [pick, setPick] = useState<PlaceOption | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);

  // When setup finishes, make the new business active and refresh the list.
  useEffect(() => {
    if (job?.status === "done" && job.result?.businessId) {
      setActiveBusinessId(String(job.result.businessId));
      void list.reload();
    }
  }, [job?.status, job?.result?.businessId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Default to the first of my businesses.
  useEffect(() => {
    const mine = list.data?.businesses ?? [];
    if (mine.length && (!active || !mine.some((m) => m.business.id === active))) setActiveBusinessId(mine[0].business.id);
  }, [list.data, active]);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setPick(null);
    setSearching(true);
    try {
      const r = await fetch(`/api/places/search?q=${encodeURIComponent(query)}`).then((r) => r.json());
      if (r.error) throw new Error(r.error);
      setResults(r.results);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false);
    }
  }

  const mine = list.data?.businesses ?? [];
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">My business</h1>
          <p className="text-sm text-zinc-600">
            Find your business by name and city. The app maps the area around it from open data, links it to Google, and builds a profile from the web.
          </p>
        </div>

        <Card title="Find your business">
          <form onSubmit={search} className="flex gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. Caffe Medici, Austin TX"
              className="flex-1 rounded-md border border-zinc-300 px-3 py-1.5 text-sm outline-none focus:border-zinc-500"
            />
            <Button type="submit" disabled={!query.trim() || searching}>
              {searching ? "Searching…" : "Search"}
            </Button>
          </form>
          {list.data && !list.data.googleEnabled && (
            <p className="mt-2 text-xs text-zinc-500">Google Places isn’t configured, so this searches businesses already in the database.</p>
          )}
          {err && <div className="mt-3"><ErrorNote>{err}</ErrorNote></div>}
          {results && (
            <ul className="mt-3 divide-y divide-zinc-100 rounded-md border border-zinc-200">
              {results.length === 0 && <li className="p-3 text-sm text-zinc-500">No matches.</li>}
              {results.map((r) => (
                <li key={r.placeId ?? r.businessId} className="flex items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{r.name}</div>
                    <div className="truncate text-xs text-zinc-500">
                      {r.address} {r.category && <>· {humanize(r.category)}</>}
                    </div>
                  </div>
                  <Button variant="secondary" onClick={() => setPick(r)}>
                    This is mine
                  </Button>
                </li>
              ))}
              {results.length > 0 && results[0].kind === "google" && (
                <li className="p-2 text-right text-[11px] text-zinc-400">Search results from Google</li>
              )}
            </ul>
          )}
        </Card>

        {pick && <ConfirmForm pick={pick} onStarted={(id) => { setJobId(id); setPick(null); setResults(null); }} />}

        {jobId && job && (
          <Card title="Setting up">
            {job.status === "queued" || job.status === "running" ? (
              <div className="space-y-1">
                <Spinner label="Mapping the area (Overture + OpenStreetMap), linking Google places, matching your business…" />
                <p className="text-xs text-zinc-500">This takes about a minute. The web profile is built right after, in the background.</p>
              </div>
            ) : job.status === "done" ? (
              <SetupResult result={job.result} />
            ) : (
              <ErrorNote>{job.error ?? "Setup failed"}</ErrorNote>
            )}
          </Card>
        )}

        {active && mine.some((m) => m.business.id === active) && <ProfileEditor id={active} />}
      </div>

      <aside className="space-y-4">
        <Card title="Your businesses">
          {list.loading && !list.data && <Spinner />}
          {mine.length === 0 && list.data && <Empty>None yet. Search for yours to get started.</Empty>}
          <ul className="space-y-2">
            {mine.map((m) => (
              <li
                key={m.business.id}
                className={`rounded-md border p-3 ${m.business.id === active ? "border-zinc-900" : "border-zinc-200"}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={`/businesses/${m.business.id}`} className="truncate text-sm font-medium hover:underline">
                      {m.business.name}
                    </Link>
                    <div className="truncate text-xs text-zinc-500">
                      {[m.business.address, m.business.city].filter(Boolean).join(", ")}
                    </div>
                  </div>
                  {m.business.id === active ? <Badge tone="blue">active</Badge> : (
                    <Button variant="ghost" onClick={() => setActiveBusinessId(m.business.id)}>Use</Button>
                  )}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {m.business.primaryCategory && <Badge>{humanize(m.business.primaryCategory)}</Badge>}
                  {m.profile ? <RevenueBadge band={m.profile.revenueBand} kind={m.profile.revenueKind} /> : <Badge>profile pending</Badge>}
                </div>
                <button
                  className="mt-2 text-xs text-zinc-400 hover:text-red-700"
                  onClick={async () => {
                    await postJson(`/api/my-business?id=${m.business.id}`, undefined, "DELETE");
                    if (m.business.id === active) setActiveBusinessId(null);
                    void list.reload();
                  }}
                >
                  Remove from my businesses
                </button>
              </li>
            ))}
          </ul>
        </Card>
      </aside>
    </div>
  );
}

function ConfirmForm({ pick, onStarted }: { pick: PlaceOption; onStarted: (jobId: string) => void }) {
  const [name, setName] = useState(pick.name);
  const [address, setAddress] = useState(pick.address ?? "");
  const [website, setWebsite] = useState("");
  const [radiusM, setRadiusM] = useState(3219);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await postJson<{ jobId: string }>("/api/my-business", {
        placeId: pick.placeId,
        businessId: pick.businessId,
        name,
        address: address || null,
        website: website || null,
        category: pick.category,
        radiusM,
      });
      onStarted(r.jobId);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Confirm your business">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          <span className="text-zinc-600">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5" />
        </label>
        <label className="text-sm">
          <span className="text-zinc-600">Website (optional, improves the profile)</span>
          <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://…" className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5" />
        </label>
        <label className="text-sm sm:col-span-2">
          <span className="text-zinc-600">Address</span>
          <input value={address} onChange={(e) => setAddress(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5" />
        </label>
        <label className="text-sm">
          <span className="text-zinc-600">Area to map around it</span>
          <select value={radiusM} onChange={(e) => setRadiusM(Number(e.target.value))} className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1.5">
            {RADII.map((r) => (
              <option key={r.m} value={r.m}>{r.label}</option>
            ))}
          </select>
        </label>
        <div className="flex items-end justify-end gap-2">
          <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Starting…" : "Set up"}</Button>
        </div>
        {err && <div className="sm:col-span-2"><ErrorNote>{err}</ErrorNote></div>}
        <p className="text-xs text-zinc-500 sm:col-span-2">
          Mapping the area is free. Building the web profile uses about 5 Tavily credits and a few cents of Claude.
        </p>
      </form>
    </Card>
  );
}

function SetupResult({ result }: { result: Record<string, unknown> | null }) {
  const d = result?.discovery as
    | { perSource: Record<string, { found: number; stats?: { inserted: number; merged: number } ; error?: string }>; google?: { found: number; linked: number; googleOnly: string[]; error?: string } }
    | undefined;
  return (
    <div className="space-y-2 text-sm">
      <p>
        {result?.matched ? "Matched your business to the open-data record." : "Your business wasn’t in the open data, so it was added from what you confirmed."}{" "}
        Its web profile is being built now.
      </p>
      {d && (
        <ul className="text-xs text-zinc-600">
          {Object.entries(d.perSource).map(([k, v]) => (
            <li key={k}>
              {k}: {v.error ? <span className="text-red-700">{v.error}</span> : <>{v.found} places ({v.stats?.inserted ?? 0} new)</>}
            </li>
          ))}
          {d.google && (
            <li>
              google: {d.google.error ? <span className="text-red-700">{d.google.error}</span> : <>{d.google.found} places, {d.google.linked} linked, {d.google.googleOnly.length} not in open data</>}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

type Detail = {
  business: { id: string; name: string; profileTier: string };
  profile: { summary: string; ownerEdited: boolean } | null;
  tags: Tag[];
  jobs: Array<{ id: string; status: string }>;
};

const EDITABLE: Array<{ facet: string; label: string }> = [
  { facet: "offering", label: "Offerings" },
  { facet: "segment", label: "Customers" },
  { facet: "attribute", label: "Attributes" },
  { facet: "channel", label: "Channels" },
];

function ProfileEditor({ id }: { id: string }) {
  const d = useJson<Detail>(`/api/businesses/${id}`, { pollMs: 5_000 });
  const [adding, setAdding] = useState<Record<string, string>>({});
  if (!d.data) return d.error ? <ErrorNote>{d.error}</ErrorNote> : <Spinner />;
  const { business, profile, tags, jobs } = d.data;
  const busy = jobs.length > 0;

  async function edit(body: unknown) {
    await postJson(`/api/businesses/${id}/tags`, body);
    void d.reload();
  }

  return (
    <Card
      title={<>Profile: {business.name}</>}
      action={
        <div className="flex items-center gap-2">
          {busy && <Spinner label="building profile…" />}
          <Link href={`/businesses/${id}`} className="text-sm text-zinc-600 hover:underline">Full profile →</Link>
        </div>
      }
    >
      {profile ? <p className="mb-4 text-sm text-zinc-700">{profile.summary}</p> : !busy && <p className="mb-4 text-sm text-zinc-500">No web profile yet.</p>}
      <div className="space-y-3">
        {EDITABLE.map((f) => (
          <div key={f.facet}>
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">{f.label}</div>
            <div className="flex flex-wrap items-center gap-2">
              <TagChips tags={tags} facets={[f.facet]} max={50} onRemove={(t) => edit({ remove: [{ facet: t.facet, slug: t.slug }] })} />
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = adding[f.facet]?.trim();
                  if (!v) return;
                  setAdding({ ...adding, [f.facet]: "" });
                  void edit({ add: [{ facet: f.facet, label: v }] });
                }}
              >
                <input
                  value={adding[f.facet] ?? ""}
                  onChange={(e) => setAdding({ ...adding, [f.facet]: e.target.value })}
                  placeholder="+ add"
                  className="w-28 rounded border border-dashed border-zinc-300 px-1.5 py-0.5 text-xs outline-none focus:border-zinc-500"
                />
              </form>
            </div>
          </div>
        ))}
      </div>
      {profile?.ownerEdited && <p className="mt-3 text-xs text-zinc-500">You’ve edited these tags, so refreshes won’t overwrite them.</p>}
    </Card>
  );
}
