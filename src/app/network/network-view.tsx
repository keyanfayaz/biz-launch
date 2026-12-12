"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { postJson, useActiveBusinessId, useJson } from "@/components/hooks";
import { Badge, Button, Card, Empty, ErrorNote, RevenueBadge, Spinner, cx, fmtMiles, humanize } from "@/components/ui";
import type { MapGroup, MapItem, NetNode, Network, NetworkMap, ProfileLite, StoredNoTavily, StoredPair, WebHit } from "@/lib/network";
import type { ComparisonPoint } from "@/db/schema";

const MI = 1609.344;
const RADII = [0.5, 1, 2, 3];
const W = 1000;
const H = 760;
const CX = W / 2;
const CY = H / 2;
const R_HUB = 165;
const R_BIZ = 300;

type Relation = NetNode["relation"];
const REL: Record<Relation, { label: string; one: string; color: string; tone: "red" | "green" | "blue" | "violet" | "amber" }> = {
  competitor: { label: "Competitors", one: "Competitor", color: "#dc2626", tone: "red" },
  customer: { label: "Customers", one: "Potential customer", color: "#7c3aed", tone: "violet" },
  partner: { label: "Partners", one: "Partner", color: "#16a34a", tone: "green" },
  supplier: { label: "Suppliers", one: "Supplier", color: "#d97706", tone: "amber" },
  helper: { label: "Can help you", one: "Can help you", color: "#2563eb", tone: "blue" },
};
const FACET: Record<string, { label: string; color: string }> = {
  offering: { label: "Offerings", color: "#7c3aed" },
  segment: { label: "Customers", color: "#db2777" },
  attribute: { label: "Attributes", color: "#d97706" },
  channel: { label: "Channels", color: "#0d9488" },
};

type Selected = { type: "base" } | { type: "group"; key: string } | { type: "biz"; id: string };

const facts = (p: ProfileLite | null) =>
  p
    ? p.offerings.length +
      p.segments.length +
      p.attributes.length +
      p.channels.length +
      p.strengths.length +
      p.complaints.length +
      p.recentNews.length +
      (p.priceTier ? 1 : 0) +
      (p.employees ? 1 : 0) +
      (p.revenue.band ? 1 : 0)
    : 0;
const factsLabel = (n: number) => (n === 1 ? "1 fact" : `${n} facts`);
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Up to two lines of about `max` characters, for the group labels. */
function wrap(text: string, max = 20): string[] {
  const lines: string[] = [""];
  for (const w of text.split(/\s+/)) {
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = w;
    else if ((cur + " " + w).length <= max) lines[lines.length - 1] = `${cur} ${w}`;
    else lines.push(w);
  }
  return lines.length > 2 ? [lines[0], trunc(lines.slice(1).join(" "), max)] : lines;
}

/**
 * You at the center; Claude's groups on an inner ring; each group's businesses on the outer ring in the same
 * sector, so every line reads "you → why → who". Sectors are sized by group size, with a floor so labels fit.
 */
function layout(map: NetworkMap, nodes: NetNode[], hidden: Set<string>) {
  const groups = map.groups
    .filter((g) => !hidden.has(g.relation))
    .map((g) => ({ g, members: nodes.filter((n) => n.groupKey === g.key) }))
    .filter((x) => x.members.length);
  const weight = (m: number) => Math.max(m + 1.2, 4);
  const total = groups.reduce((s, x) => s + weight(x.members.length), 0) || 1;
  let a0 = -Math.PI / 2 - (Math.PI * weight(groups[0]?.members.length ?? 0)) / total;
  const hubs = new Map<string, { x: number; y: number }>();
  const biz = new Map<string, { x: number; y: number }>();
  for (const { g, members } of groups) {
    const span = (2 * Math.PI * weight(members.length)) / total;
    const mid = a0 + span / 2;
    hubs.set(g.key, { x: CX + Math.cos(mid) * R_HUB, y: CY + Math.sin(mid) * R_HUB });
    const usable = span * 0.82;
    members.forEach((n, i) => {
      const a = mid - usable / 2 + (usable * (i + 0.5)) / members.length;
      const r = R_BIZ + (members.length > 2 ? (i % 2 ? 26 : -8) : 0);
      biz.set(n.id, { x: CX + Math.cos(a) * r, y: CY + Math.sin(a) * r });
    });
    a0 += span;
  }
  return { groups, hubs, biz };
}

export default function NetworkView() {
  const activeId = useActiveBusinessId();
  const [radiusMi, setRadiusMi] = useState(1);
  const radiusM = Math.round(radiusMi * MI);
  const url = activeId ? `/api/network?businessId=${encodeURIComponent(activeId)}&radiusM=${radiusM}` : null;
  const { data, error, loading, reload } = useJson<Network>(url);
  const [selected, setSelected] = useState<Selected>({ type: "base" });
  const [hover, setHover] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [pairs, setPairs] = useState<Record<string, StoredPair>>({});
  const [noTavily, setNoTavily] = useState<Record<string, StoredNoTavily>>({});
  const [building, setBuilding] = useState(false);
  const [buildErr, setBuildErr] = useState<string | null>(null);

  const map = data?.map ?? null;
  const lay = useMemo(() => (data?.map ? layout(data.map, data.nodes, hidden) : null), [data, hidden]);
  const nodeBy = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);
  const groupBy = useMemo(() => new Map((data?.map?.groups ?? []).map((g) => [g.key, g])), [data]);

  if (!activeId) return <Empty>Pick your business on the My business page first.</Empty>;
  if (error && !data) return <ErrorNote>{error}</ErrorNote>;
  if (loading || !data) return <Spinner label="Loading your network…" />;

  const build = async (force: boolean) => {
    setBuilding(true);
    setBuildErr(null);
    try {
      await postJson("/api/network/map", { businessId: data.base.id, radiusM, force });
      setSelected({ type: "base" });
      await reload();
    } catch (e) {
      setBuildErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBuilding(false);
    }
  };
  const toggle = (k: string) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const count = (r: Relation) => data.nodes.filter((n) => n.relation === r).length;
  const present = (Object.keys(REL) as Relation[]).filter((r) => count(r) > 0);

  // Highlight: a business lights up its group and the line to you; a group lights up all its businesses.
  const focus = hover ?? (selected.type === "group" ? `g:${selected.key}` : selected.type === "biz" ? `b:${selected.id}` : null);
  const lit = (() => {
    if (!focus) return null;
    const s = new Set<string>([focus]);
    if (focus.startsWith("g:")) for (const n of data.nodes) if (n.groupKey === focus.slice(2)) s.add(`b:${n.id}`);
    if (focus.startsWith("b:")) {
      const n = nodeBy.get(focus.slice(2));
      if (n) s.add(`g:${n.groupKey}`);
    }
    return s;
  })();
  const dim = (id: string) => (lit ? !lit.has(id) : false);
  const pairFor = (n: NetNode) => pairs[n.id] ?? n.comparison;
  const noTFor = (id: string, cached: StoredNoTavily | null) => noTavily[id] ?? cached;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{data.base.name}&apos;s network</h1>
          <p className="text-sm text-zinc-600">
            Who around you matters, and why. Tavily checks what they did on the web this month; Claude maps how each one relates to you.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {map && !building && (
            <span className="text-xs text-zinc-500">
              Mapped {when(map.createdAt)} ·{" "}
              <button type="button" className="text-blue-700 hover:underline" onClick={() => void build(true)}>
                Rebuild
              </button>
            </span>
          )}
          <label className="text-sm text-zinc-600">
            Radius{" "}
            <select
              className="ml-1 rounded-md border border-zinc-300 bg-white px-2 py-1"
              value={radiusMi}
              disabled={building}
              onChange={(e) => {
                setRadiusMi(Number(e.target.value));
                setSelected({ type: "base" });
              }}
            >
              {RADII.map((r) => (
                <option key={r} value={r}>
                  {r} mi
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Known about you" value={factsLabel(facts(data.base.profile))} sub={`from ${data.base.evidenceCount} web sources`} />
        {map ? (
          <>
            <Stat label="On your map" value={`${data.nodes.length} businesses`} sub={`in ${map.groups.length} groups, picked by Claude`} />
            <Stat label="Competitors" value={count("competitor")} sub="same offer, same customers" color={REL.competitor.color} />
            <Stat
              label="Customers & partners"
              value={count("customer") + count("partner")}
              sub="could buy from you or work with you"
              color={REL.partner.color}
            />
            <Stat label="New this month" value={map.happening.length} sub={`from ${map.credits} Tavily searches`} color="#d97706" />
          </>
        ) : (
          <Stat label="Nearby to check" value={data.poolSize} sub="businesses within the radius" />
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Card className="p-0">
          {!map || !lay ? (
            <div className="flex min-h-[520px] flex-col items-center justify-center gap-4 p-8 text-center">
              {building ? (
                <>
                  <Spinner label="Mapping your network…" />
                  <p className="max-w-md text-sm text-zinc-500">
                    Tavily is checking what your closest neighbors and the local market did this month. Then Claude sorts {data.poolSize} nearby
                    businesses by how they relate to {data.base.name}. This takes about a minute.
                  </p>
                </>
              ) : (
                <>
                  <h2 className="text-lg font-semibold">Map your network with AI</h2>
                  <p className="max-w-md text-sm text-zinc-600">
                    Tavily checks the web for what your closest neighbors and the local market did this month. Claude then sorts {data.poolSize}{" "}
                    nearby businesses into competitors, customers, partners and helpers, with a reason for each, and picks out what to do next.
                  </p>
                  <Button onClick={() => void build(false)} disabled={!data.poolSize}>
                    Map my network
                  </Button>
                  <p className="text-xs text-zinc-400">About 10 Tavily credits and $0.10 of Claude, once; the map is saved.</p>
                </>
              )}
              {buildErr && <ErrorNote>{buildErr}</ErrorNote>}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-4 py-2 text-xs">
                {present.map((r) => (
                  <Chip key={r} on={!hidden.has(r)} color={REL[r].color} onClick={() => toggle(r)}>
                    {REL[r].label} ({count(r)})
                  </Chip>
                ))}
                <span className="ml-auto flex items-center gap-3 text-zinc-500">
                  <span className="flex items-center gap-1">
                    <svg width="14" height="14">
                      <circle cx="7" cy="7" r="5" fill="white" stroke="#71717a" strokeWidth="1.5" />
                    </svg>
                    map data only
                  </span>
                  <span className="flex items-center gap-1">
                    <svg width="14" height="14">
                      <circle cx="7" cy="7" r="5" fill="none" stroke="#d97706" strokeWidth="1.5" strokeDasharray="2 2" />
                    </svg>
                    on the web this month
                  </span>
                </span>
              </div>
              <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full select-none" onClick={() => setSelected({ type: "base" })}>
                {lay.groups.map(({ g, members }) => {
                  const h = lay.hubs.get(g.key)!;
                  const c = REL[g.relation].color;
                  const on = lit ? lit.has(`g:${g.key}`) : true;
                  return (
                    <g key={`e:${g.key}`} opacity={on ? 1 : 0.12}>
                      <line x1={CX} y1={CY} x2={h.x} y2={h.y} stroke={c} strokeWidth={2.5} opacity={0.45} />
                      {members.map((n) => {
                        const p = lay.biz.get(n.id)!;
                        const l = lit?.has(`b:${n.id}`);
                        return <line key={n.id} x1={h.x} y1={h.y} x2={p.x} y2={p.y} stroke={c} strokeWidth={l ? 2 : 1.2} opacity={l ? 0.9 : 0.35} />;
                      })}
                    </g>
                  );
                })}
                {lay.groups.flatMap(({ members }) =>
                  members.map((n) => {
                    const p = lay.biz.get(n.id)!;
                    const c = REL[n.relation].color;
                    const sel = selected.type === "biz" && selected.id === n.id;
                    const r = 11;
                    return (
                      <g
                        key={n.id}
                        className="cursor-pointer"
                        opacity={dim(`b:${n.id}`) ? 0.15 : 1}
                        onMouseEnter={() => setHover(`b:${n.id}`)}
                        onMouseLeave={() => setHover(null)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected({ type: "biz", id: n.id });
                        }}
                      >
                        <title>{`${n.name}: ${n.reason}`}</title>
                        {n.fresh.length > 0 && <circle cx={p.x} cy={p.y} r={r + 5} fill="none" stroke="#d97706" strokeWidth={1.5} strokeDasharray="3 2" />}
                        {sel && <circle cx={p.x} cy={p.y} r={r + 9} fill="none" stroke={c} strokeWidth={2} opacity={0.5} />}
                        <circle cx={p.x} cy={p.y} r={r} fill={n.profile ? c : "white"} stroke={n.profile ? "white" : c} strokeWidth={2} />
                        {pairFor(n) && (
                          <text x={p.x} y={p.y + 3.5} textAnchor="middle" fontSize={8.5} fontWeight={700} fill={n.profile ? "white" : c}>
                            AI
                          </text>
                        )}
                        <BizLabel x={p.x} y={p.y} r={r} bold={sel}>
                          {trunc(n.name, 24)}
                        </BizLabel>
                      </g>
                    );
                  }),
                )}
                {lay.groups.map(({ g, members }) => {
                  const h = lay.hubs.get(g.key)!;
                  const lines = wrap(g.label);
                  const w = Math.max(...lines.map((l) => l.length)) * 6.4 + 34;
                  const ht = lines.length * 14 + 10;
                  const c = REL[g.relation].color;
                  const sel = selected.type === "group" && selected.key === g.key;
                  return (
                    <g
                      key={`h:${g.key}`}
                      className="cursor-pointer"
                      opacity={dim(`g:${g.key}`) ? 0.25 : 1}
                      onMouseEnter={() => setHover(`g:${g.key}`)}
                      onMouseLeave={() => setHover(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelected({ type: "group", key: g.key });
                      }}
                    >
                      <title>{g.why}</title>
                      <rect x={h.x - w / 2} y={h.y - ht / 2} width={w} height={ht} rx={8} fill="white" stroke={c} strokeWidth={sel ? 2.5 : 1.5} />
                      <circle cx={h.x - w / 2 + 12} cy={h.y} r={8} fill={c} />
                      <text x={h.x - w / 2 + 12} y={h.y + 3.5} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="white">
                        {members.length}
                      </text>
                      {lines.map((l, i) => (
                        <text
                          key={i}
                          x={h.x - w / 2 + 25}
                          y={h.y - ((lines.length - 1) * 14) / 2 + i * 14 + 4}
                          fontSize={11.5}
                          fontWeight={600}
                          fill="#18181b"
                        >
                          {l}
                        </text>
                      ))}
                    </g>
                  );
                })}
                <g
                  className="cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected({ type: "base" });
                  }}
                >
                  <circle cx={CX} cy={CY} r={40} fill="#18181b" stroke={selected.type === "base" ? "#a1a1aa" : "white"} strokeWidth={3} />
                  <text x={CX} y={CY - 2} textAnchor="middle" fontSize={11.5} fontWeight={700} fill="white">
                    {trunc(data.base.name, 15)}
                  </text>
                  <text x={CX} y={CY + 13} textAnchor="middle" fontSize={9.5} fill="#d4d4d8">
                    you
                  </text>
                </g>
              </svg>
            </>
          )}
        </Card>

        <div className="space-y-4">
          {selected.type === "base" && (
            <BasePanel
              net={data}
              nodeBy={nodeBy}
              noT={noTFor(data.base.id, data.base.noTavily)}
              onNoT={(r) => setNoTavily((m) => ({ ...m, [data.base.id]: r }))}
              onPick={(id) => setSelected({ type: "biz", id })}
            />
          )}
          {selected.type === "group" && groupBy.get(selected.key) && (
            <GroupPanel g={groupBy.get(selected.key)!} nodeBy={nodeBy} onPick={(id) => setSelected({ type: "biz", id })} />
          )}
          {selected.type === "biz" && nodeBy.get(selected.id) && (
            <BizPanel
              key={selected.id}
              net={data}
              n={nodeBy.get(selected.id)!}
              group={groupBy.get(nodeBy.get(selected.id)!.groupKey)}
              pair={pairFor(nodeBy.get(selected.id)!)}
              onPair={(r) => setPairs((m) => ({ ...m, [selected.id]: r }))}
              noT={noTFor(selected.id, nodeBy.get(selected.id)!.noTavily)}
              onNoT={(r) => setNoTavily((m) => ({ ...m, [selected.id]: r }))}
              onGroup={(key) => setSelected({ type: "group", key })}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** A business label placed outward from the center, so labels around the ring don't run into each other. */
function BizLabel({ x, y, r, bold, children }: { x: number; y: number; r: number; bold: boolean; children: ReactNode }) {
  const a = Math.atan2(y - CY, x - CX);
  const c = Math.cos(a);
  const s = Math.sin(a);
  const side = c > 0.35 ? "start" : c < -0.35 ? "end" : "middle";
  const lx = side === "middle" ? x : x + c * (r + 6);
  const ly = side === "middle" ? (s > 0 ? y + r + 14 : y - r - 7) : y + s * (r + 6) + 3.5;
  return (
    <text x={lx} y={ly} textAnchor={side} fontSize={11} fontWeight={bold ? 700 : 500} fill="#27272a" paintOrder="stroke" stroke="white" strokeWidth={3}>
      {children}
    </text>
  );
}

function Stat({ label, value, sub, color }: { label: string; value: ReactNode; sub: string; color?: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-3">
      <div className="flex items-center gap-1.5 text-xs text-zinc-500">
        {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} />}
        {label}
      </div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      <div className="text-xs text-zinc-500">{sub}</div>
    </div>
  );
}

function Chip({ on, color, onClick, children }: { on: boolean; color: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx("flex items-center gap-1.5 rounded-full border px-2.5 py-1", on ? "border-zinc-300 bg-white text-zinc-800" : "border-zinc-200 bg-zinc-50 text-zinc-400")}
    >
      <span className="h-2 w-2 rounded-full" style={{ background: on ? color : "#d4d4d8" }} />
      {children}
    </button>
  );
}

function Chips({ items, empty = "—" }: { items: string[]; empty?: string }) {
  if (!items.length) return <span className="text-zinc-400">{empty}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((s) => (
        <span key={s} className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700">
          {s}
        </span>
      ))}
    </span>
  );
}

function EvidenceLinks({ items }: { items: Array<{ title: string | null; url: string; date: string | null; kind?: string }> }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1">
      {items.map((e) => (
        <li key={e.url} className="text-xs">
          <a href={e.url} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline">
            {trunc(e.title || new URL(e.url).hostname, 70)}
          </a>{" "}
          <span className="text-zinc-400">
            {e.kind ?? new URL(e.url).hostname.replace(/^www\./, "")}
            {e.date ? ` · ${e.date.slice(0, 10)}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

function BizChips({ ids, nodeBy, onPick }: { ids: string[]; nodeBy: Map<string, NetNode>; onPick: (id: string) => void }) {
  const ns = ids.map((id) => nodeBy.get(id)).filter((n): n is NetNode => Boolean(n));
  if (!ns.length) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {ns.map((n) => (
        <button
          key={n.id}
          type="button"
          onClick={() => onPick(n.id)}
          className="flex items-center gap-1 rounded-full border border-zinc-200 px-2 py-0.5 text-xs text-zinc-700 hover:bg-zinc-50"
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: REL[n.relation].color }} />
          {n.name}
        </button>
      ))}
    </span>
  );
}

function Items({ items, nodeBy, onPick }: { items: Array<MapItem & { title?: string }>; nodeBy: Map<string, NetNode>; onPick: (id: string) => void }) {
  return (
    <ul className="space-y-3">
      {items.map((m, i) => (
        <li key={i} className="text-sm">
          {m.title && <div className="font-medium text-zinc-900">{m.title}</div>}
          <p className="text-zinc-700">{m.text}</p>
          <BizChips ids={m.businessIds} nodeBy={nodeBy} onPick={onPick} />
          <Sources s={m.sources} />
        </li>
      ))}
    </ul>
  );
}

function BasePanel({
  net,
  nodeBy,
  noT,
  onNoT,
  onPick,
}: {
  net: Network;
  nodeBy: Map<string, NetNode>;
  noT: StoredNoTavily | null;
  onNoT: (r: StoredNoTavily) => void;
  onPick: (id: string) => void;
}) {
  const b = net.base;
  const map = net.map;
  const byFacet = (f: string) => net.tags.filter((t) => t.facet === f);
  return (
    <>
      {map && (
        <>
          <Card title="Your network at a glance">
            <p className="text-sm text-zinc-700">{map.summary}</p>
          </Card>
          <Card title="What's new around you">
            {map.happening.length ? (
              <Items items={map.happening} nodeBy={nodeBy} onPick={onPick} />
            ) : (
              <p className="text-sm text-zinc-500">Nothing on the web this month that matters to you.</p>
            )}
            <p className="mt-3 text-xs text-zinc-400">
              Tavily, past month: {map.checked} neighbors and &ldquo;{map.queries.join("”, “")}&rdquo;.
            </p>
          </Card>
          {map.moves.length > 0 && (
            <Card title="What you could do this month">
              <Items items={map.moves} nodeBy={nodeBy} onPick={onPick} />
            </Card>
          )}
        </>
      )}
      <Card title={`What we know about ${b.name}`}>
        {b.profile ? (
          <div className="space-y-3 text-sm">
            <p className="text-zinc-700">{b.profile.summary}</p>
            <div className="flex flex-wrap items-center gap-2">
              <RevenueBadge band={b.profile.revenue.band} kind={b.profile.revenue.kind} />
              {b.ownerProvided && <Badge tone="violet">owner-provided profile</Badge>}
              <span className="text-xs text-zinc-500">{b.evidenceCount} web sources via Tavily</span>
            </div>
            {Object.keys(FACET).map((f) =>
              byFacet(f).length ? (
                <div key={f}>
                  <div className="mb-1 text-xs font-medium" style={{ color: FACET[f].color }}>
                    {FACET[f].label}
                  </div>
                  <Chips items={byFacet(f).map((t) => t.label)} />
                </div>
              ) : null,
            )}
            <EvidenceLinks items={b.evidence} />
          </div>
        ) : (
          <Empty>No web profile yet. Build one from the My business page.</Empty>
        )}
      </Card>
      {b.profile && <TavilyToggle businessId={b.id} profile={b.profile} evidenceCount={b.evidenceCount} noT={noT} onNoT={onNoT} />}
    </>
  );
}

function GroupPanel({ g, nodeBy, onPick }: { g: MapGroup; nodeBy: Map<string, NetNode>; onPick: (id: string) => void }) {
  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          {g.label}
          <Badge tone={REL[g.relation].tone}>{REL[g.relation].label}</Badge>
        </span>
      }
    >
      <p className="mb-3 text-sm text-zinc-600">{g.why}</p>
      <ul className="space-y-1">
        {g.members.map((m) => {
          const n = nodeBy.get(m.id);
          if (!n) return null;
          return (
            <li key={m.id}>
              <button type="button" onClick={() => onPick(m.id)} className="w-full rounded-md p-2 text-left hover:bg-zinc-50">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span className="h-2 w-2 rounded-full" style={{ background: REL[n.relation].color }} />
                  {n.name}
                  <span className="ml-auto text-xs font-normal text-zinc-500">{fmtMiles(n.distanceM)}</span>
                </div>
                <p className="mt-0.5 text-xs text-zinc-600">{m.reason}</p>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function BizPanel({
  net,
  n,
  group,
  pair,
  onPair,
  noT,
  onNoT,
  onGroup,
}: {
  net: Network;
  n: NetNode;
  group: MapGroup | undefined;
  pair: StoredPair | null;
  onPair: (r: StoredPair) => void;
  noT: StoredNoTavily | null;
  onNoT: (r: StoredNoTavily) => void;
  onGroup: (key: string) => void;
}) {
  const tagLabel = new Map(net.tags.map((t) => [t.key, t.label]));
  return (
    <>
      <Card
        title={
          <span className="flex flex-wrap items-center gap-2">
            {n.name}
            <Badge tone={REL[n.relation].tone}>{REL[n.relation].one}</Badge>
          </span>
        }
        action={
          <Link href={`/businesses/${n.id}`} className="text-xs text-blue-700 hover:underline">
            Full profile →
          </Link>
        }
      >
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-1 text-xs text-zinc-500">
            {humanize(n.category)} · {fmtMiles(n.distanceM)} away{n.isChain ? " · chain" : ""}
            {n.profile && <RevenueBadge band={n.profile.revenue.band} kind={n.profile.revenue.kind} />}
          </div>
          <div className="rounded-md border-l-2 bg-zinc-50 px-3 py-2" style={{ borderColor: REL[n.relation].color }}>
            <div className="text-xs font-medium text-zinc-500">
              Why it&apos;s on your map
              {group && (
                <>
                  {" · "}
                  <button type="button" className="text-blue-700 hover:underline" onClick={() => onGroup(group.key)}>
                    {group.label}
                  </button>
                </>
              )}
            </div>
            <p className="mt-0.5 text-zinc-800">{n.reason}</p>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-zinc-500">On the web this month (Tavily)</div>
            {n.fresh.length ? <EvidenceLinks items={n.fresh as WebHit[]} /> : <span className="text-xs text-zinc-400">Not checked, or nothing new found.</span>}
          </div>
          {n.profile && (n.profile.hiring || n.profile.expanding || n.profile.recentNews.length > 0) && (
            <div>
              <div className="mb-1 text-xs font-medium text-zinc-500">What they&apos;re up to</div>
              <div className="flex gap-1">
                {n.profile.hiring && <Badge tone="green">hiring</Badge>}
                {n.profile.expanding && <Badge tone="green">expanding</Badge>}
              </div>
              {n.profile.recentNews.map((x) => (
                <p key={x} className="text-sm text-zinc-700">
                  • {x}
                </p>
              ))}
            </div>
          )}
          {n.sharedTags.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium text-zinc-500">In common with you</div>
              <Chips items={n.sharedTags.map((k) => tagLabel.get(k) ?? k.split(":")[1].replace(/_/g, " "))} />
            </div>
          )}
          {n.evidence.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium text-zinc-500">Sources on file</div>
              <EvidenceLinks items={n.evidence} />
            </div>
          )}
        </div>
      </Card>
      {n.profile && <TavilyToggle businessId={n.id} profile={n.profile} evidenceCount={n.evidenceCount} noT={noT} onNoT={onNoT} />}
      <CompareCard baseId={net.base.id} baseName={net.base.name} n={n} pair={pair} onPair={onPair} />
    </>
  );
}

/** The same profile with and without Tavily's web evidence; the "without" one is generated once, then cached. */
function TavilyToggle({
  businessId,
  profile,
  evidenceCount,
  noT,
  onNoT,
}: {
  businessId: string;
  profile: ProfileLite;
  evidenceCount: number;
  noT: StoredNoTavily | null;
  onNoT: (r: StoredNoTavily) => void;
}) {
  const [mode, setMode] = useState<"with" | "without">("with");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!evidenceCount) return null;

  const pick = async (m: "with" | "without") => {
    setMode(m);
    if (m === "without" && !noT && !busy) {
      setBusy(true);
      setErr(null);
      try {
        onNoT(await postJson<StoredNoTavily>("/api/network/no-tavily", { businessId }));
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    }
  };
  const shown = mode === "with" ? profile : noT?.profile ?? null;
  return (
    <Card
      title="Profile quality"
      action={
        <span className="inline-flex rounded-md border border-zinc-200 p-0.5 text-xs">
          {(["with", "without"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => void pick(m)}
              className={cx("rounded px-2 py-1", mode === m ? (m === "with" ? "bg-blue-600 text-white" : "bg-zinc-800 text-white") : "text-zinc-600 hover:bg-zinc-50")}
            >
              {m === "with" ? "With Tavily" : "Without Tavily"}
            </button>
          ))}
        </span>
      }
    >
      <div className="mb-3 grid grid-cols-2 gap-2 text-center text-xs">
        <div className="rounded-md bg-zinc-50 p-2">
          <div className="text-zinc-500">Without Tavily</div>
          <div className="text-base font-semibold text-zinc-700">{noT ? factsLabel(facts(noT.profile)) : "—"}</div>
          <div className="text-zinc-500">map listing only</div>
        </div>
        <div className="rounded-md bg-blue-50 p-2">
          <div className="text-blue-800">With Tavily</div>
          <div className="text-base font-semibold text-blue-900">{factsLabel(facts(profile))}</div>
          <div className="text-blue-800">{evidenceCount} web sources</div>
        </div>
      </div>
      {busy && <Spinner label="Asking Claude with the map listing only (about 10 s, cached after)…" />}
      {err && <ErrorNote>{err}</ErrorNote>}
      {shown && <ProfileFields p={shown} />}
      {mode === "without" && noT && (
        <p className="mt-2 text-xs text-zinc-400">Generated {new Date(noT.createdAt).toLocaleString()} and cached.</p>
      )}
    </Card>
  );
}

function ProfileFields({ p }: { p: ProfileLite }) {
  const rows: Array<[string, ReactNode]> = [
    ["Summary", <span key="s" className="text-zinc-700">{p.summary}</span>],
    ["Offerings", <Chips key="o" items={p.offerings} />],
    ["Customers", <Chips key="c" items={p.segments} />],
    ["Price", p.priceTier ? "$".repeat(p.priceTier) : <span className="text-zinc-400">unknown</span>],
    ["Praised for", <Chips key="st" items={p.strengths} />],
    ["Complaints", <Chips key="co" items={p.complaints} empty="none found" />],
    ["Employees", p.employees ?? <span className="text-zinc-400">unknown</span>],
    [
      "Revenue",
      <span key="r" className="space-y-1">
        <RevenueBadge band={p.revenue.band} kind={p.revenue.kind} />
        {p.revenue.rationale && <span className="block text-xs text-zinc-500">{p.revenue.rationale}</span>}
      </span>,
    ],
  ];
  return (
    <dl className="divide-y divide-zinc-100 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex gap-3 py-1.5">
          <dt className="w-20 shrink-0 text-xs text-zinc-500">{k}</dt>
          <dd className="min-w-0 flex-1">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function CompareCard({
  baseId,
  baseName,
  n,
  pair,
  onPair,
}: {
  baseId: string;
  baseName: string;
  n: NetNode;
  pair: StoredPair | null;
  onPair: (r: StoredPair) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (force: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      onPair(await postJson<StoredPair>("/api/network/compare", { businessId: baseId, otherId: n.id, force }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      title="AI comparison"
      action={
        pair && !busy ? (
          <button type="button" onClick={() => void run(true)} className="text-xs text-zinc-500 hover:text-zinc-800">
            Run again
          </button>
        ) : null
      }
    >
      {busy && <Spinner label={`Claude is comparing ${n.name} with ${baseName} (about 15 s)…`} />}
      {err && <ErrorNote>{err}</ErrorNote>}
      {!pair && !busy && (
        <div className="space-y-2 text-sm text-zinc-600">
          <p>
            Ask Claude how {n.name} relates to {baseName}: what you have in common, how you differ, what they&apos;re doing
            lately and what you could do about it. Every point cites its sources.
          </p>
          <Button onClick={() => void run(false)}>Compare with {baseName}</Button>
          <p className="text-xs text-zinc-400">About $0.03 the first time; the result is cached.</p>
        </div>
      )}
      {pair && !busy && (
        <div className="space-y-3 text-sm">
          <p className="font-medium text-zinc-900">{pair.headline}</p>
          <Badge tone="violet">{pair.relationship}</Badge>
          <Points title="In common" items={pair.similarities} />
          <Points title="Differences" items={pair.differences} />
          <Points title="What they're doing lately" items={pair.theirMoves} />
          {pair.opportunities.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">What you could do</div>
              <ul className="space-y-2">
                {pair.opportunities.map((o) => (
                  <li key={o.title} className="rounded-md border border-green-200 bg-green-50 p-2">
                    <div className="font-medium text-green-900">{o.title}</div>
                    <p className="text-zinc-700">{o.text}</p>
                    <Sources s={o.sources} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-zinc-400">Generated {new Date(pair.createdAt).toLocaleString()} and cached.</p>
        </div>
      )}
    </Card>
  );
}

function Points({ title, items }: { title: string; items: ComparisonPoint[] }) {
  if (!items.length) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}</div>
      <ul className="space-y-1.5">
        {items.map((p) => (
          <li key={p.text}>
            <p className="text-zinc-700">{p.text}</p>
            <Sources s={p.sources} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Sources({ s }: { s: ComparisonPoint["sources"] }) {
  return (
    <span className="mt-0.5 flex flex-wrap gap-1">
      {s.map((x, i) =>
        x.url ? (
          <a key={i} href={x.url} target="_blank" rel="noreferrer" className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] text-blue-700 hover:underline">
            {trunc(x.label, 40)}
          </a>
        ) : (
          <span key={i} className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-500">
            {x.label}
          </span>
        ),
      )}
    </span>
  );
}
