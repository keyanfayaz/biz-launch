import Link from "next/link";
import type { ReactNode } from "react";

export const REVENUE_LABEL: Record<string, string> = {
  lt1m: "< $1M",
  "1to5m": "$1–5M",
  "5to10m": "$5–10M",
  "10to50m": "$10–50M",
  gt50m: "$50M+",
};

export function cx(...c: Array<string | false | null | undefined>) {
  return c.filter(Boolean).join(" ");
}

export function Card({ children, className, title, action }: { children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode }) {
  return (
    <section className={cx("rounded-lg border border-zinc-200 bg-white p-4", className)}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title && <h2 className="text-sm font-semibold text-zinc-800">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Button({
  children,
  onClick,
  disabled,
  variant = "primary",
  type = "button",
  className,
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  type?: "button" | "submit";
  className?: string;
  title?: string;
}) {
  const v = {
    primary: "bg-zinc-900 text-white hover:bg-zinc-700",
    secondary: "border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50",
    ghost: "text-zinc-600 hover:bg-zinc-100",
    danger: "border border-red-200 bg-white text-red-700 hover:bg-red-50",
  }[variant];
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={cx("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50", v, className)}
    >
      {children}
    </button>
  );
}

export function Badge({ children, tone = "zinc", title }: { children: ReactNode; tone?: "zinc" | "green" | "amber" | "blue" | "red" | "violet"; title?: string }) {
  const t = {
    zinc: "bg-zinc-100 text-zinc-700",
    green: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200",
    amber: "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
    blue: "bg-sky-50 text-sky-700 ring-1 ring-sky-200",
    red: "bg-red-50 text-red-700 ring-1 ring-red-200",
    violet: "bg-violet-50 text-violet-700 ring-1 ring-violet-200",
  }[tone];
  return (
    <span title={title} className={cx("inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium", t)}>
      {children}
    </span>
  );
}

export function RevenueBadge({ band, kind, title }: { band: string | null | undefined; kind: string | null | undefined; title?: string }) {
  if (!band || kind === "unknown") return <Badge title={title ?? "No revenue figure or basis for an estimate yet"}>revenue unknown</Badge>;
  return kind === "reported" ? (
    <Badge tone="green" title={title ?? "A published figure"}>
      {REVENUE_LABEL[band]} · reported
    </Badge>
  ) : (
    <Badge tone="amber" title={title ?? "Estimated by Claude from the evidence"}>
      {REVENUE_LABEL[band]} · est.
    </Badge>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-zinc-500">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-zinc-300 border-t-zinc-700" />
      {label}
    </span>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-md border border-dashed border-zinc-300 px-4 py-6 text-center text-sm text-zinc-500">{children}</div>;
}

export const fmtMiles = (m: number) => {
  const mi = m / 1609.344;
  return mi < 0.1 ? `${Math.round(m * 3.28084)} ft` : `${mi.toFixed(mi < 10 ? 1 : 0)} mi`;
};
export const humanize = (s: string | null | undefined) =>
  s ? (s.replace(/_/g, " ").charAt(0).toUpperCase() + s.replace(/_/g, " ").slice(1)) : "";

export function BizLink({ id, name }: { id: string; name: string }) {
  return (
    <Link href={`/businesses/${id}`} className="font-medium text-zinc-900 hover:underline">
      {name}
    </Link>
  );
}

export type Tag = { facet: string; slug: string; label: string; tier: string };

export function TagChips({ tags, facets, max = 12, onRemove }: { tags: Tag[]; facets?: string[]; max?: number; onRemove?: (t: Tag) => void }) {
  const list = (facets ? tags.filter((t) => facets.includes(t.facet)) : tags).slice(0, max);
  if (!list.length) return null;
  const tone: Record<string, string> = {
    offering: "bg-sky-50 text-sky-800",
    segment: "bg-violet-50 text-violet-800",
    attribute: "bg-zinc-100 text-zinc-700",
    channel: "bg-emerald-50 text-emerald-800",
    industry: "bg-amber-50 text-amber-900",
    price: "bg-rose-50 text-rose-800",
    model: "bg-indigo-50 text-indigo-800",
  };
  return (
    <div className="flex flex-wrap gap-1">
      {list.map((t) => (
        <span
          key={`${t.facet}:${t.slug}`}
          title={`${t.facet} · ${t.tier === "user" ? "added by you" : t.tier === "deep" ? "from the web profile" : "from map data"}`}
          className={cx("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs", tone[t.facet] ?? "bg-zinc-100")}
        >
          {t.label}
          {onRemove && (
            <button onClick={() => onRemove(t)} className="text-zinc-400 hover:text-zinc-900" aria-label={`Remove ${t.label}`}>
              ×
            </button>
          )}
        </span>
      ))}
    </div>
  );
}
