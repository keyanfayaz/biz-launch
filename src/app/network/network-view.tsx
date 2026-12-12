"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { forceCollide, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from "d3-force";
import { postJson, useActiveBusinessId, useJson } from "@/components/hooks";
import { Badge, Button, Card, Empty, ErrorNote, RevenueBadge, Spinner, cx, fmtMiles, humanize } from "@/components/ui";
import type { NetNode, Network, NetTag, ProfileLite, StoredNoTavily, StoredPair } from "@/lib/network";
import type { ComparisonPoint } from "@/db/schema";

const MI = 1609.344;
const RADII = [0.5, 1, 2, 3];
const W = 960;
const H = 660;
const CX = W / 2;
const CY = H / 2;

type Relation = NetNode["relation"];
const REL: Record<Relation, { label: string; one: string; color: string; tone: "red" | "green" | "blue"; hint: string }> = {
  competitor: { label: "Competitors", one: "Competitor", color: "#dc2626", tone: "red", hint: "Same offer, same customers, nearby" },
  partner: { label: "Partners & customers", one: "Partner or customer", color: "#16a34a", tone: "green", hint: "Different offer, shared customers or channels" },
  helps: { label: "Can help you", one: "Can help you", color: "#2563eb", tone: "blue", hint: "Marketing, printing, suppliers, events…" },
};
const FACET: Record<string, { label: string; color: string }> = {
  offering: { label: "Offerings", color: "#7c3aed" },
  segment: { label: "Customers", color: "#db2777" },
  attribute: { label: "Attributes", color: "#d97706" },
  channel: { label: "Channels", color: "#0d9488" },
};

type Selected = { type: "base" } | { type: "biz"; id: string } | { type: "tag"; key: string };
type LNode = SimulationNodeDatum & { id: string; kind: "base" | "tag" | "biz"; r: number; score: number };
type LLink = { source: string | LNode; target: string | LNode; kind: "own" | "shared" | "rel" };

const isActive = (p: ProfileLite | null) => Boolean(p && (p.hiring || p.expanding || p.recentNews.length));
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

/**
 * Layout, computed once per dataset: you at the center, your traits on an inner ring, businesses on an outer
 * ring grouped into sectors by relationship (closer = stronger match). Each trait sits near the businesses
 * that share it; a light force pass then removes overlaps.
 */
function layout(net: Network) {
  const order: Relation[] = ["competitor", "partner", "helps"];
  const biz = [...net.nodes].sort((a, b) => order.indexOf(a.relation) - order.indexOf(b.relation) || b.score - a.score);
  const angle = new Map<string, number>();
  biz.forEach((n, i) => angle.set(`b:${n.id}`, -Math.PI / 2 + (2 * Math.PI * (i + 0.5)) / Math.max(biz.length, 1)));
  const free = net.tags.filter((t) => !biz.some((n) => n.sharedTags.includes(t.key)));
  net.tags.forEach((t) => {
    const sharing = biz.filter((n) => n.sharedTags.includes(t.key));
    if (sharing.length) {
      const sx = sharing.reduce((s, n) => s + Math.cos(angle.get(`b:${n.id}`)!), 0);
      const sy = sharing.reduce((s, n) => s + Math.sin(angle.get(`b:${n.id}`)!), 0);
      angle.set(`t:${t.key}`, Math.atan2(sy, sx));
    } else {
      angle.set(`t:${t.key}`, -Math.PI / 2 + (2 * Math.PI * (free.indexOf(t) + 0.5)) / Math.max(free.length, 1));
    }
  });
  const target = (id: string, radius: number) => ({ tx: CX + Math.cos(angle.get(id)!) * radius, ty: CY + Math.sin(angle.get(id)!) * radius });

  type TNode = LNode & { tx: number; ty: number };
  const nodes: TNode[] = [
    { id: "base", kind: "base", r: 30, score: 1, fx: CX, fy: CY, tx: CX, ty: CY },
    ...net.tags.map((t) => {
      const g = target(`t:${t.key}`, 128);
      return { id: `t:${t.key}`, kind: "tag" as const, r: 5 + Math.min(t.sharedBy, 6), score: 1, x: g.tx, y: g.ty, ...g };
    }),
    ...biz.map((n, i) => {
      const g = target(`b:${n.id}`, 215 + (1 - n.score) * 70 + (i % 2 ? 14 : -14));
      return { id: `b:${n.id}`, kind: "biz" as const, r: 9 + n.score * 9, score: n.score, x: g.tx, y: g.ty, ...g };
    }),
  ];
  const tagIds = new Set(net.tags.map((t) => t.key));
  const links: LLink[] = [
    ...net.tags.map((t) => ({ source: "base", target: `t:${t.key}`, kind: "own" as const })),
    ...net.nodes.flatMap((n) =>
      n.sharedTags.filter((k) => tagIds.has(k)).map((k) => ({ source: `b:${n.id}`, target: `t:${k}`, kind: "shared" as const })),
    ),
    ...net.nodes.map((n) => ({ source: "base", target: `b:${n.id}`, kind: "rel" as const })),
  ];
  const sim = forceSimulation<TNode>(nodes)
    .force("x", forceX<TNode>((d) => d.tx).strength(0.3))
    .force("y", forceY<TNode>((d) => d.ty).strength(0.3))
    .force("charge", forceManyBody<TNode>().strength(-25))
    .force("collide", forceCollide<TNode>((d) => d.r + (d.kind === "biz" ? 10 : 6)))
    .stop();
  for (let i = 0; i < 200; i++) sim.tick();
  const pos = new Map<string, { x: number; y: number; r: number }>();
  for (const n of nodes) {
    pos.set(n.id, { x: Math.max(50, Math.min(W - 50, n.x ?? CX)), y: Math.max(30, Math.min(H - 34, n.y ?? CY)), r: n.r });
  }
  const adj = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, new Set());
    adj.get(a)!.add(b);
  };
  const flat = links.map((l) => ({ a: l.source as string, b: l.target as string, kind: l.kind }));
  for (const l of links) {
    const a = typeof l.source === "string" ? l.source : l.source.id;
    const b = typeof l.target === "string" ? l.target : l.target.id;
    add(a, b);
    add(b, a);
  }
  return {
    pos,
    adj,
    links: flat.map((l, i) => {
      const s = links[i].source;
      const t = links[i].target;
      return { a: typeof s === "string" ? s : s.id, b: typeof t === "string" ? t : t.id, kind: l.kind };
    }),
  };
}

export default function NetworkView() {
  const activeId = useActiveBusinessId();
  const [radiusMi, setRadiusMi] = useState(1);
  const url = activeId ? `/api/network?businessId=${encodeURIComponent(activeId)}&radiusM=${Math.round(radiusMi * MI)}` : null;
  const { data, error, loading } = useJson<Network>(url);
  const [selected, setSelected] = useState<Selected>({ type: "base" });
  const [hover, setHover] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [pairs, setPairs] = useState<Record<string, StoredPair>>({});
  const [noTavily, setNoTavily] = useState<Record<string, StoredNoTavily>>({});

  const lay = useMemo(() => (data ? layout(data) : null), [data]);
  const nodeBy = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);

  if (!activeId) return <Empty>Pick your business on the My business page first.</Empty>;
  if (error && !data) return <ErrorNote>{error}</ErrorNote>;
  if (loading || !data || !lay) return <Spinner label="Mapping your network…" />;

  const counts = (r: Relation) => data.nodes.filter((n) => n.relation === r).length;
  const visible = (id: string) => {
    if (id === "base") return true;
    if (id.startsWith("t:")) return !hidden.has("tags");
    const n = nodeBy.get(id.slice(2));
    return Boolean(n && !hidden.has(n.relation));
  };
  const selId = selected.type === "base" ? "base" : selected.type === "biz" ? `b:${selected.id}` : `t:${selected.key}`;
  const focus = hover ?? (selected.type === "base" ? null : selId);
  const near = focus ? new Set([focus, ...(lay.adj.get(focus) ?? [])]) : null;
  const dim = (id: string) => (near ? !near.has(id) : false);
  const toggle = (k: string) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const active = data.nodes.filter((n) => isActive(n.profile));
  const pairFor = (n: NetNode) => pairs[n.id] ?? n.comparison;
  const noTFor = (id: string, cached: StoredNoTavily | null) => noTavily[id] ?? cached;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{data.base.name}&apos;s network</h1>
          <p className="text-sm text-zinc-600">
            What the web says about you, and what the businesses around you are up to. Click anything to dig in.
          </p>
        </div>
        <label className="text-sm text-zinc-600">
          Radius{" "}
          <select
            className="ml-1 rounded-md border border-zinc-300 bg-white px-2 py-1"
            value={radiusMi}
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

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Known about you" value={factsLabel(facts(data.base.profile))} sub={`from ${data.base.evidenceCount} web sources`} />
        <Stat label="Competitors" value={counts("competitor")} sub="closest by offer, customers, price, distance" color={REL.competitor.color} />
        <Stat label="Partners & customers" value={counts("partner")} sub="different offer, same customers" color={REL.partner.color} />
        <Stat label="Can help you" value={counts("helps")} sub="one per kind of help" color={REL.helps.color} />
        <Stat label="Active lately" value={active.length} sub="hiring, expanding or in the news" color="#d97706" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Card className="p-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-4 py-2 text-xs">
            {(Object.keys(REL) as Relation[]).map((r) => (
              <Chip key={r} on={!hidden.has(r)} color={REL[r].color} onClick={() => toggle(r)} title={REL[r].hint}>
                {REL[r].label} ({counts(r)})
              </Chip>
            ))}
            <Chip on={!hidden.has("tags")} color="#7c3aed" onClick={() => toggle("tags")} title="Your tags, from your profile">
              What you&apos;re known for ({data.tags.length})
            </Chip>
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
                active lately
              </span>
            </span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full select-none" onClick={() => setSelected({ type: "base" })}>
            <circle cx={CX} cy={CY} r={135} fill="none" stroke="#f4f4f5" strokeWidth={1} />
            <circle cx={CX} cy={CY} r={270} fill="none" stroke="#f4f4f5" strokeWidth={1} />
            {lay.links.map((l, i) => {
              if (!visible(l.a) || !visible(l.b)) return null;
              const a = lay.pos.get(l.a)!;
              const b = lay.pos.get(l.b)!;
              const lit = focus != null && (l.a === focus || l.b === focus);
              const biz = l.a.startsWith("b:") ? nodeBy.get(l.a.slice(2)) : l.b.startsWith("b:") ? nodeBy.get(l.b.slice(2)) : null;
              const color = l.kind === "own" ? "#a1a1aa" : biz ? REL[biz.relation].color : "#a1a1aa";
              const base = l.kind === "rel" ? (biz && biz.sharedTags.length ? 0.06 : 0.22) : l.kind === "own" ? 0.35 : 0.2;
              return (
                <line
                  key={i}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={color}
                  strokeWidth={lit ? 1.8 : 1}
                  strokeDasharray={l.kind === "rel" ? "4 4" : undefined}
                  opacity={near ? (lit ? 0.9 : 0.04) : base}
                />
              );
            })}
            {data.tags.map((t) => {
              const id = `t:${t.key}`;
              if (!visible(id)) return null;
              const p = lay.pos.get(id)!;
              const f = FACET[t.facet] ?? FACET.attribute;
              const showLabel = t.sharedBy > 0 || near?.has(id);
              return (
                <g
                  key={id}
                  className="cursor-pointer"
                  opacity={dim(id) ? 0.15 : 1}
                  onMouseEnter={() => setHover(id)}
                  onMouseLeave={() => setHover(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected({ type: "tag", key: t.key });
                  }}
                >
                  <circle cx={p.x} cy={p.y} r={p.r} fill={f.color} stroke="white" strokeWidth={1.5} />
                  {showLabel && (
                    <text x={p.x} y={p.y - p.r - 4} textAnchor="middle" fontSize={10} fill="#52525b" paintOrder="stroke" stroke="white" strokeWidth={3}>
                      {trunc(t.label, 22)}
                    </text>
                  )}
                </g>
              );
            })}
            {data.nodes.map((n) => {
              const id = `b:${n.id}`;
              if (!visible(id)) return null;
              const p = lay.pos.get(id)!;
              const c = REL[n.relation].color;
              const sel = selId === id;
              return (
                <g
                  key={id}
                  className="cursor-pointer"
                  opacity={dim(id) ? 0.15 : 1}
                  onMouseEnter={() => setHover(id)}
                  onMouseLeave={() => setHover(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected({ type: "biz", id: n.id });
                  }}
                >
                  {isActive(n.profile) && <circle cx={p.x} cy={p.y} r={p.r + 5} fill="none" stroke="#d97706" strokeWidth={1.5} strokeDasharray="3 2" />}
                  {sel && <circle cx={p.x} cy={p.y} r={p.r + 9} fill="none" stroke={c} strokeWidth={2} opacity={0.5} />}
                  <circle cx={p.x} cy={p.y} r={p.r} fill={n.profile ? c : "white"} stroke={n.profile ? "white" : c} strokeWidth={2} />
                  {pairFor(n) && (
                    <text x={p.x} y={p.y + 3.5} textAnchor="middle" fontSize={9} fontWeight={700} fill={n.profile ? "white" : c}>
                      AI
                    </text>
                  )}
                  <BizLabel x={p.x} y={p.y} r={p.r} bold={sel}>
                    {trunc(n.name, 24)}
                  </BizLabel>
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
              <circle cx={CX} cy={CY} r={34} fill="#18181b" stroke={selected.type === "base" ? "#a1a1aa" : "white"} strokeWidth={3} />
              <text x={CX} y={CY - 2} textAnchor="middle" fontSize={11} fontWeight={700} fill="white">
                {trunc(data.base.name, 14)}
              </text>
              <text x={CX} y={CY + 12} textAnchor="middle" fontSize={9} fill="#d4d4d8">
                you
              </text>
            </g>
          </svg>
        </Card>

        <div className="space-y-4">
          {selected.type === "base" && (
            <BasePanel
              net={data}
              noT={noTFor(data.base.id, data.base.noTavily)}
              onNoT={(r) => setNoTavily((m) => ({ ...m, [data.base.id]: r }))}
              active={active}
              onPick={(id) => setSelected({ type: "biz", id })}
            />
          )}
          {selected.type === "biz" && nodeBy.get(selected.id) && (
            <BizPanel
              key={selected.id}
              net={data}
              n={nodeBy.get(selected.id)!}
              pair={pairFor(nodeBy.get(selected.id)!)}
              onPair={(r) => setPairs((m) => ({ ...m, [selected.id]: r }))}
              noT={noTFor(selected.id, nodeBy.get(selected.id)!.noTavily)}
              onNoT={(r) => setNoTavily((m) => ({ ...m, [selected.id]: r }))}
              onTag={(key) => setSelected({ type: "tag", key })}
            />
          )}
          {selected.type === "tag" && (
            <TagPanel
              tag={data.tags.find((t) => t.key === selected.key)}
              nodes={data.nodes.filter((n) => n.sharedTags.includes(selected.key))}
              onPick={(id) => setSelected({ type: "biz", id })}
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
  const ly = side === "middle" ? (s > 0 ? y + r + 13 : y - r - 6) : y + s * (r + 6) + 3.5;
  return (
    <text x={lx} y={ly} textAnchor={side} fontSize={10.5} fontWeight={bold ? 700 : 500} fill="#27272a" paintOrder="stroke" stroke="white" strokeWidth={3}>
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

function Chip({ on, color, onClick, title, children }: { on: boolean; color: string; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cx("flex items-center gap-1.5 rounded-full border px-2.5 py-1", on ? "border-zinc-300 bg-white text-zinc-800" : "border-zinc-200 bg-zinc-50 text-zinc-400")}
    >
      <span className="h-2 w-2 rounded-full" style={{ background: on ? color : "#d4d4d8" }} />
      {children}
    </button>
  );
}

function Chips({ items, empty = "—", tone }: { items: string[]; empty?: string; tone?: string }) {
  if (!items.length) return <span className="text-zinc-400">{empty}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((s) => (
        <span key={s} className={cx("rounded px-1.5 py-0.5 text-xs", tone ?? "bg-zinc-100 text-zinc-700")}>
          {s}
        </span>
      ))}
    </span>
  );
}

function EvidenceLinks({ items }: { items: Array<{ title: string | null; url: string; date: string | null; kind: string }> }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1">
      {items.map((e) => (
        <li key={e.url} className="text-xs">
          <a href={e.url} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline">
            {trunc(e.title || new URL(e.url).hostname, 70)}
          </a>{" "}
          <span className="text-zinc-400">
            {e.kind}
            {e.date ? ` · ${e.date.slice(0, 10)}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Signals({ p }: { p: ProfileLite }) {
  if (!isActive(p)) return <span className="text-sm text-zinc-400">Nothing recent in the evidence.</span>;
  return (
    <div className="space-y-1">
      <div className="flex gap-1">
        {p.hiring && <Badge tone="green">hiring</Badge>}
        {p.expanding && <Badge tone="green">expanding</Badge>}
      </div>
      {p.recentNews.map((n) => (
        <p key={n} className="text-sm text-zinc-700">
          • {n}
        </p>
      ))}
    </div>
  );
}

function BasePanel({
  net,
  noT,
  onNoT,
  active,
  onPick,
}: {
  net: Network;
  noT: StoredNoTavily | null;
  onNoT: (r: StoredNoTavily) => void;
  active: NetNode[];
  onPick: (id: string) => void;
}) {
  const b = net.base;
  const byFacet = (f: string) => net.tags.filter((t) => t.facet === f);
  return (
    <>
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
                  <span className="flex flex-wrap gap-1">
                    {byFacet(f).map((t) => (
                      <span key={t.key} className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700" title={`${t.sharedBy} nearby businesses share this`}>
                        {t.label}
                        {t.sharedBy > 0 && <span className="ml-1 text-zinc-400">·{t.sharedBy}</span>}
                      </span>
                    ))}
                  </span>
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
      <Card title="What's happening around you">
        {active.length ? (
          <ul className="space-y-2">
            {active.slice(0, 8).map((n) => (
              <li key={n.id}>
                <button type="button" onClick={() => onPick(n.id)} className="w-full rounded-md p-2 text-left hover:bg-zinc-50">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="h-2 w-2 rounded-full" style={{ background: REL[n.relation].color }} />
                    {n.name}
                    {n.profile?.hiring && <Badge tone="green">hiring</Badge>}
                    {n.profile?.expanding && <Badge tone="green">expanding</Badge>}
                  </div>
                  {n.profile?.recentNews[0] && <p className="mt-0.5 text-xs text-zinc-600">{trunc(n.profile.recentNews[0], 140)}</p>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No recent activity found for nearby businesses yet.</Empty>
        )}
      </Card>
    </>
  );
}

function BizPanel({
  net,
  n,
  pair,
  onPair,
  noT,
  onNoT,
  onTag,
}: {
  net: Network;
  n: NetNode;
  pair: StoredPair | null;
  onPair: (r: StoredPair) => void;
  noT: StoredNoTavily | null;
  onNoT: (r: StoredNoTavily) => void;
  onTag: (key: string) => void;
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
          <div className="text-xs text-zinc-500">
            {humanize(n.category)} · {fmtMiles(n.distanceM)} away{n.isChain ? " · chain" : ""}
            {n.profile && (
              <>
                {" · "}
                <RevenueBadge band={n.profile.revenue.band} kind={n.profile.revenue.kind} />
              </>
            )}
          </div>
          {n.helpNote && <p className="rounded-md bg-blue-50 px-2 py-1.5 text-blue-900">{n.helpNote}</p>}
          <div>
            <div className="mb-1 text-xs font-medium text-zinc-500">Match {Math.round(n.score * 100)}%</div>
            <div className="space-y-1">
              {Object.entries(n.breakdown).map(([k, v]) => (
                <div key={k} className="flex items-center gap-2 text-xs">
                  <span className="w-32 shrink-0 text-zinc-500">{humanize(k)}</span>
                  <span className="h-1.5 flex-1 rounded bg-zinc-100">
                    <span className="block h-1.5 rounded" style={{ width: `${Math.round(v * 100)}%`, background: REL[n.relation].color }} />
                  </span>
                  <span className="w-8 text-right text-zinc-500">{Math.round(v * 100)}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-zinc-500">In common with you ({n.sharedTags.length})</div>
            {n.sharedTags.length ? (
              <span className="flex flex-wrap gap-1">
                {n.sharedTags.map((k) => (
                  <button key={k} type="button" onClick={() => onTag(k)} className="rounded bg-violet-50 px-1.5 py-0.5 text-xs text-violet-800 hover:bg-violet-100">
                    {tagLabel.get(k) ?? k.split(":")[1].replace(/_/g, " ")}
                  </button>
                ))}
              </span>
            ) : (
              <span className="text-zinc-400">No shared traits in the profiles.</span>
            )}
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-zinc-500">What they&apos;re up to</div>
            {n.profile ? <Signals p={n.profile} /> : <span className="text-zinc-400">Map data only: no web profile yet.</span>}
            <div className="mt-2">
              <EvidenceLinks items={n.evidence} />
            </div>
          </div>
        </div>
      </Card>
      {n.profile && <TavilyToggle businessId={n.id} profile={n.profile} evidenceCount={n.evidenceCount} noT={noT} onNoT={onNoT} />}
      <CompareCard baseId={net.base.id} baseName={net.base.name} n={n} pair={pair} onPair={onPair} />
    </>
  );
}

function TagPanel({ tag, nodes, onPick }: { tag: NetTag | undefined; nodes: NetNode[]; onPick: (id: string) => void }) {
  if (!tag) return null;
  return (
    <Card title={`"${tag.label}"`}>
      <p className="mb-3 text-sm text-zinc-600">
        {FACET[tag.facet]?.label ?? humanize(tag.facet)} in your profile.{" "}
        {nodes.length ? `${nodes.length} nearby ${nodes.length === 1 ? "business shares" : "businesses share"} it:` : "No nearby business in the graph shares it: it sets you apart."}
      </p>
      <ul className="space-y-1">
        {nodes.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => onPick(n.id)} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-zinc-50">
              <span className="h-2 w-2 rounded-full" style={{ background: REL[n.relation].color }} />
              {n.name}
              <span className="ml-auto text-xs text-zinc-500">{fmtMiles(n.distanceM)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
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
