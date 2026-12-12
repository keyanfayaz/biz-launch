import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, Card, RevenueBadge, cx, humanize } from "@/components/ui";
import raw from "@/data/compare.json";

export const metadata: Metadata = {
  title: "How it works · Local Business Intel",
  description: "What the app feeds Claude, with and without Tavily, and what that changes.",
};

/** Shape written by scripts/compare-snapshot.ts. */
type Profile = {
  summary: string;
  offerings: string[];
  segments: string[];
  priceTier: number | null;
  businessModel: string | null;
  channels: string[];
  attributes: string[];
  strengths: string[];
  complaints: string[];
  hiring: boolean;
  expanding: boolean;
  recentNews: string[];
  employees: string | null;
  ownership: string | null;
  yearFounded: number | null;
  revenue: { kind: string; band: string | null; confidence: string | null; rationale: string };
};
type Compare = {
  id: string;
  name: string;
  isMine: boolean;
  category: string | null;
  address: string;
  website: string | null;
  evidence: Array<{ kind: string; url: string; title: string | null; date: string | null; snippet: string; chars: number }>;
  prompt: { withoutChars: number; withChars: number; without: string; withShort: string };
  tags: { light: number; deep: number };
  without: Profile;
  with: Profile;
};
const data = raw as unknown as { generatedAt: string; model: string; businesses: Compare[] };

const STEPS: Array<{ n: number; title: string; body: string; tone: string }> = [
  { n: 1, title: "Map data", body: "Overture Maps + OpenStreetMap: name, category, address, website, phone. Free, every business.", tone: "border-zinc-300 bg-white" },
  { n: 2, title: "Tavily", body: "Map the business's own site, extract its about/menu/pricing pages, search the web for mentions from the last 3 years.", tone: "border-blue-300 bg-blue-50" },
  { n: 3, title: "Claude Sonnet", body: "Turns listing + evidence into a structured profile: offerings, customers, price, revenue (reported or estimated), signals.", tone: "border-violet-300 bg-violet-50" },
  { n: 4, title: "Match scoring", body: "Explainable scores: offerings and NAICS overlap, shared customers, price, distance.", tone: "border-zinc-300 bg-white" },
  { n: 5, title: "Claude Opus", body: "Insights for your business. Each must cite evidence ids; uncited claims are dropped.", tone: "border-violet-300 bg-violet-50" },
];

export default function HowItWorks() {
  return (
    <div className="space-y-10">
      <section className="rounded-xl border border-zinc-200 bg-white px-8 py-10">
        <p className="text-sm font-medium text-blue-700">Claude × Tavily</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Know your local market from the open web.</h1>
        <p className="mt-3 max-w-3xl text-zinc-600">
          Local Business Intel maps every real business around yours, profiles the ones that matter from their websites and
          what the web says about them, and turns that into insights you can act on: how you compare with competitors, how
          you stack up against your local industry, and what you could do together with businesses nearby.
        </p>
        <div className="mt-6 flex flex-wrap gap-3 text-sm">
          <Link href="/my-business" className="rounded-md bg-zinc-900 px-4 py-2 font-medium text-white hover:bg-zinc-700">
            Set up my business
          </Link>
          <Link href="/explore" className="rounded-md border border-zinc-300 px-4 py-2 font-medium hover:bg-zinc-50">
            Explore the area
          </Link>
          <Link href="/analyses/new" className="rounded-md border border-zinc-300 px-4 py-2 font-medium hover:bg-zinc-50">
            Run an analysis
          </Link>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold">The pipeline</h2>
        <ol className="mt-3 grid gap-3 md:grid-cols-5">
          {STEPS.map((s) => (
            <li key={s.n} className={cx("rounded-lg border p-4", s.tone)}>
              <div className="text-xs font-semibold text-zinc-500">Step {s.n}</div>
              <div className="mt-1 font-semibold">{s.title}</div>
              <p className="mt-1 text-sm text-zinc-600">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">With and without Tavily</h2>
        <p className="max-w-3xl text-sm text-zinc-600">
          Same model ({data.model}), same instructions, same business. On the left Claude only gets the map listing; on the
          right it also gets what Tavily found. Both profiles are real outputs, captured{" "}
          {new Date(data.generatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.
        </p>
      </section>

      {data.businesses.map((b) => (
        <BusinessCompare key={b.id} b={b} />
      ))}
    </div>
  );
}

function BusinessCompare({ b }: { b: Compare }) {
  const byKind = (k: string) => b.evidence.filter((e) => e.kind === k);
  const site = byKind("website");
  const web = b.evidence.filter((e) => e.kind !== "website");
  const facts = (p: Profile) =>
    p.offerings.length + p.segments.length + p.attributes.length + p.channels.length + p.strengths.length + p.complaints.length + p.recentNews.length;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <h3 className="text-xl font-semibold">{b.name}</h3>
        {b.isMine && <Badge tone="blue">my business</Badge>}
        <span className="text-sm text-zinc-500">
          {humanize(b.category)} · {b.address}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Delta label="Sources Claude reads" without="1 listing" with={`${site.length} site pages + ${web.length} web results`} />
        <Delta label="Input size" without={`${kb(b.prompt.withoutChars)}`} with={kb(b.prompt.withChars)} />
        <Delta label="Facts in the profile" without={String(facts(b.without))} with={String(facts(b.with))} />
        <Delta
          label="Annual revenue"
          without={revText(b.without)}
          with={revText(b.with)}
        />
        <Delta label="Tags for matching" without={String(b.tags.light)} with={String(b.tags.light + b.tags.deep)} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={<span>Without Tavily <span className="font-normal text-zinc-500">· map listing only</span></span>}>
          <Inputs>
            <InputRow label="Listing">name, category, address, website URL, phone, chain flag</InputRow>
            <InputRow label="Web evidence">none</InputRow>
          </Inputs>
          <ProfileView p={b.without} />
        </Card>
        <Card
          className="border-blue-300 ring-1 ring-blue-100"
          title={<span>With Tavily <span className="font-normal text-zinc-500">· listing + web evidence</span></span>}
        >
          <Inputs>
            <InputRow label="Listing">same as left</InputRow>
            <InputRow label="Own website">
              {site.length} pages via Tavily map + extract
            </InputRow>
            <InputRow label="Rest of the web">{web.length} results via Tavily search (last 3 years)</InputRow>
          </Inputs>
          <ProfileView p={b.with} />
        </Card>
      </div>

      <details className="rounded-lg border border-zinc-200 bg-white p-4">
        <summary className="cursor-pointer text-sm font-medium">What Tavily found ({b.evidence.length} sources)</summary>
        <ul className="mt-3 space-y-3">
          {b.evidence.map((e) => (
            <li key={e.url} className="text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={e.kind === "website" ? "blue" : e.kind === "news" ? "violet" : "zinc"}>{e.kind}</Badge>
                <a href={e.url} target="_blank" rel="noreferrer" className="font-medium text-blue-700 hover:underline">
                  {e.title || e.url}
                </a>
                {e.date && <span className="text-xs text-zinc-500">{e.date.slice(0, 10)}</span>}
              </div>
              <p className="mt-1 text-zinc-600">{e.snippet}</p>
            </li>
          ))}
        </ul>
      </details>

      <details className="rounded-lg border border-zinc-200 bg-white p-4">
        <summary className="cursor-pointer text-sm font-medium">The exact structure sent to Claude</summary>
        <div className="mt-3 grid gap-4 lg:grid-cols-2">
          <PromptBlock title={`Without Tavily · ${kb(b.prompt.withoutChars)}`} text={b.prompt.without} />
          <PromptBlock
            title={`With Tavily · ${kb(b.prompt.withChars)} (evidence shortened here)`}
            text={b.prompt.withShort}
          />
        </div>
      </details>
    </section>
  );
}

const kb = (chars: number) => `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0)}k chars`;

function revText(p: Profile): string {
  const r = p.revenue;
  if (r.kind === "unknown" || !r.band) return "unknown";
  const label: Record<string, string> = { lt1m: "< $1M", "1to5m": "$1–5M", "5to10m": "$5–10M", "10to50m": "$10–50M", gt50m: "$50M+" };
  return `${label[r.band]} ${r.kind === "reported" ? "reported" : `est. (${r.confidence ?? "low"})`}`;
}

function Delta({ label, without, with: withT }: { label: string; without: string; with: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-3">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="mt-1 text-sm text-zinc-500 line-through decoration-zinc-300">{without}</div>
      <div className="text-sm font-semibold text-blue-800">{withT}</div>
    </div>
  );
}

function Inputs({ children }: { children: ReactNode }) {
  return (
    <div className="mb-4 rounded-md bg-zinc-50 p-3">
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">Claude is given</div>
      <dl className="space-y-1 text-sm">{children}</dl>
    </div>
  );
}

function InputRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-32 shrink-0 text-zinc-500">{label}</dt>
      <dd>{children}</dd>
    </div>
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

function ProfileView({ p }: { p: Profile }) {
  const rows: Array<[string, ReactNode]> = [
    ["Summary", <span key="s" className="text-zinc-700">{p.summary}</span>],
    ["Offerings", <Chips key="o" items={p.offerings} />],
    ["Customers", <Chips key="c" items={p.segments} />],
    ["Price tier", p.priceTier ? "$".repeat(p.priceTier) : <span className="text-zinc-400">unknown</span>],
    ["Channels", <Chips key="ch" items={p.channels.map((c) => humanize(c))} />],
    ["Attributes", <Chips key="a" items={p.attributes} />],
    ["Praised for", <Chips key="st" items={p.strengths} />],
    ["Complaints", <Chips key="co" items={p.complaints} empty="none found" />],
    [
      "Signals",
      <span key="sig" className="space-y-1">
        <span className="flex gap-1">
          {p.hiring && <Badge tone="green">hiring</Badge>}
          {p.expanding && <Badge tone="green">expanding</Badge>}
          {!p.hiring && !p.expanding && !p.recentNews.length && <span className="text-zinc-400">—</span>}
        </span>
        {p.recentNews.map((n) => (
          <span key={n} className="block text-xs text-zinc-600">
            • {n}
          </span>
        ))}
      </span>,
    ],
    ["Employees", p.employees ?? <span className="text-zinc-400">unknown</span>],
    ["Ownership", humanize(p.ownership ?? "unknown")],
    [
      "Revenue",
      <span key="r" className="space-y-1">
        <RevenueBadge band={p.revenue.band} kind={p.revenue.kind} />
        {p.revenue.rationale && <span className="block text-xs text-zinc-600">{p.revenue.rationale}</span>}
      </span>,
    ],
  ];
  return (
    <dl className="divide-y divide-zinc-100 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex gap-3 py-2">
          <dt className="w-24 shrink-0 text-zinc-500">{k}</dt>
          <dd className="min-w-0 flex-1">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function PromptBlock({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-zinc-500">{title}</div>
      <pre className="max-h-96 overflow-auto rounded-md bg-zinc-900 p-3 text-xs leading-relaxed text-zinc-100 whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  );
}
