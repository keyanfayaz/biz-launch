"use client";

import { useJson } from "@/components/hooks";
import { Badge, BizLink, Card, ErrorNote, fmtMiles, humanize, Spinner } from "@/components/ui";

type Helper = { id: string; name: string; distanceM: number; address: string | null; isChain: boolean; kind: string | null; why: string; summary: string | null };
type Group = { key: string; label: string; help: string; total: number; items: Helper[] };

/** Nearby businesses that can help yours, grouped by need. */
export function HelpersView({ businessId, radiusM }: { businessId: string; radiusM: number }) {
  const r = useJson<{ groups: Group[] }>(`/api/helpers?businessId=${businessId}&radiusM=${radiusM}`);
  if (r.error) return <ErrorNote>{r.error}</ErrorNote>;
  if (!r.data) return <Spinner label="Finding businesses that can help…" />;
  if (!r.data.groups.length) return <p className="text-sm text-zinc-500">No helpers found in this radius. Try a larger one.</p>;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {r.data.groups.map((g) => (
        <Card key={g.key} title={<span>{g.label} <span className="text-xs font-normal text-zinc-500">({g.total} nearby)</span></span>}>
          <p className="mb-3 text-sm text-zinc-600">{g.help}</p>
          <ul className="space-y-2">
            {g.items.map((h) => (
              <li key={h.id} className="text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <BizLink id={h.id} name={h.name} />
                  {h.kind && <Badge>{humanize(h.kind)}</Badge>}
                  {h.isChain && <Badge tone="amber">chain</Badge>}
                  <span className="text-xs text-zinc-500">{fmtMiles(h.distanceM)}</span>
                </div>
                <p className="text-xs text-zinc-600">{h.why !== g.help ? h.why : (h.summary ?? h.address ?? "")}</p>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}
