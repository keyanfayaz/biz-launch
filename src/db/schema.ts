import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`);
const updatedAt = () =>
  integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`)
    .$onUpdateFn(() => new Date());

export type SourceName = "overture" | "osm" | "google" | "tavily_web" | "user";
export type RevenueBand = "lt1m" | "1to5m" | "5to10m" | "10to50m" | "gt50m";
export type RevenueKind = "reported" | "estimated" | "unknown";

export type IngestStamp = Partial<Record<SourceName, number>>;

/** A saved discovery area (center + radius). "Refresh area" re-scans it. */
export const areas = sqliteTable("areas", {
  id: id(),
  label: text("label").notNull(),
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  radiusM: real("radius_m").notNull(),
  lastIngest: text("last_ingest", { mode: "json" }).$type<IngestStamp>().notNull().default({}),
  createdAt: createdAt(),
});

/** The canonical, merged business record. */
export const businesses = sqliteTable(
  "businesses",
  {
    id: id(),
    name: text("name").notNull(),
    nameNorm: text("name_norm").notNull(),
    lat: real("lat").notNull(),
    lng: real("lng").notNull(),
    /** Which source the stored coordinates came from. Google coordinates expire after 30 days. */
    coordsSource: text("coords_source").$type<SourceName>().notNull(),
    coordsExpiresAt: integer("coords_expires_at", { mode: "timestamp_ms" }),
    address: text("address"),
    city: text("city"),
    region: text("region"),
    postcode: text("postcode"),
    country: text("country"),
    websiteUrl: text("website_url"),
    websiteDomain: text("website_domain"),
    phone: text("phone"),
    primaryCategory: text("primary_category"),
    categories: text("categories", { mode: "json" }).$type<string[]>().notNull().default([]),
    naics: text("naics"),
    brand: text("brand"),
    isChain: integer("is_chain", { mode: "boolean" }).notNull().default(false),
    status: text("status").$type<"active" | "possibly_closed" | "closed">().notNull().default("active"),
    profileTier: text("profile_tier").$type<"light" | "deep">().notNull().default("light"),
    isMine: integer("is_mine", { mode: "boolean" }).notNull().default(false),
    googlePlaceId: text("google_place_id"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("businesses_lat_lng").on(t.lat, t.lng),
    index("businesses_domain").on(t.websiteDomain),
    index("businesses_phone").on(t.phone),
    index("businesses_naics").on(t.naics),
    uniqueIndex("businesses_google_place").on(t.googlePlaceId),
  ],
);

/** One row per record a source gave us. Raw payloads are stored only for sources whose terms allow it. */
export const businessSources = sqliteTable(
  "business_sources",
  {
    id: id(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    source: text("source").$type<SourceName>().notNull(),
    sourceId: text("source_id").notNull(),
    raw: text("raw", { mode: "json" }).$type<Record<string, unknown> | null>(),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("business_sources_source_id").on(t.source, t.sourceId),
    index("business_sources_business").on(t.businessId),
  ],
);

/** Which source supplied each canonical field. */
export const fieldProvenance = sqliteTable(
  "field_provenance",
  {
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    source: text("source").$type<SourceName>().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.businessId, t.field] })],
);

export type RevenueInfo = {
  kind: RevenueKind;
  /** Reported figures. */
  amountUsd?: number | null;
  year?: number | null;
  /** Estimated band (also set for reported figures, derived from the amount). */
  band?: RevenueBand | null;
  confidence?: "low" | "medium" | "high" | null;
  rationale?: string | null;
  evidenceIds: string[];
};

export type ProfileSignals = {
  hiring: boolean;
  expanding: boolean;
  recentNews: string[];
};

/** The deep profile produced from Tavily evidence by Claude. */
export const profiles = sqliteTable("profiles", {
  businessId: text("business_id")
    .primaryKey()
    .references(() => businesses.id, { onDelete: "cascade" }),
  summary: text("summary").notNull(),
  offerings: text("offerings", { mode: "json" }).$type<string[]>().notNull().default([]),
  customerSegments: text("customer_segments", { mode: "json" }).$type<string[]>().notNull().default([]),
  priceTier: integer("price_tier"),
  businessModel: text("business_model"),
  channels: text("channels", { mode: "json" }).$type<string[]>().notNull().default([]),
  attributes: text("attributes", { mode: "json" }).$type<string[]>().notNull().default([]),
  strengths: text("strengths", { mode: "json" }).$type<string[]>().notNull().default([]),
  complaints: text("complaints", { mode: "json" }).$type<string[]>().notNull().default([]),
  signals: text("signals", { mode: "json" })
    .$type<ProfileSignals>()
    .notNull()
    .default({ hiring: false, expanding: false, recentNews: [] }),
  employeeMin: integer("employee_min"),
  employeeMax: integer("employee_max"),
  ownership: text("ownership").$type<"independent" | "franchise" | "chain_owned" | "unknown">(),
  yearFounded: integer("year_founded"),
  revenue: text("revenue", { mode: "json" }).$type<RevenueInfo>().notNull(),
  revenueBand: text("revenue_band").$type<RevenueBand>(),
  revenueKind: text("revenue_kind").$type<RevenueKind>().notNull().default("unknown"),
  model: text("model").notNull(),
  contentHash: text("content_hash").notNull(),
  ownerEdited: integer("owner_edited", { mode: "boolean" }).notNull().default(false),
  enrichedAt: integer("enriched_at", { mode: "timestamp_ms" }).notNull(),
});

/** Controlled vocabulary for tags, grouped by facet. */
export const tags = sqliteTable(
  "tags",
  {
    id: id(),
    facet: text("facet").$type<TagFacet>().notNull(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
  },
  (t) => [uniqueIndex("tags_facet_slug").on(t.facet, t.slug)],
);

export type TagFacet =
  | "industry"
  | "offering"
  | "segment"
  | "price"
  | "model"
  | "channel"
  | "attribute";

export const businessTags = sqliteTable(
  "business_tags",
  {
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    confidence: real("confidence").notNull().default(1),
    tier: text("tier").$type<"light" | "deep" | "user">().notNull(),
  },
  (t) => [primaryKey({ columns: [t.businessId, t.tagId] }), index("business_tags_tag").on(t.tagId)],
);

/** Every claim in a profile or insight points back to rows here. */
export const evidence = sqliteTable(
  "evidence",
  {
    id: id(),
    businessId: text("business_id").references(() => businesses.id, { onDelete: "cascade" }),
    analysisId: text("analysis_id").references(() => analyses.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    title: text("title"),
    content: text("content").notNull(),
    kind: text("kind").$type<"website" | "news" | "mention" | "listing" | "industry">().notNull(),
    publishedDate: text("published_date"),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("evidence_business").on(t.businessId), index("evidence_analysis").on(t.analysisId)],
);

export type AnalysisType = "competitors" | "industry" | "opportunity";
export type AnalysisParams = {
  radiusM: number;
  maxRevenueBand?: RevenueBand | null;
  includeUnknownRevenue: boolean;
  topN: number;
  selectedBusinessIds?: string[];
};
export type AnalysisProgress = { step: string; pct: number; message?: string };

export const analyses = sqliteTable("analyses", {
  id: id(),
  type: text("type").$type<AnalysisType>().notNull(),
  baseBusinessId: text("base_business_id")
    .notNull()
    .references(() => businesses.id, { onDelete: "cascade" }),
  params: text("params", { mode: "json" }).$type<AnalysisParams>().notNull(),
  status: text("status").$type<"queued" | "running" | "done" | "error">().notNull().default("queued"),
  progress: text("progress", { mode: "json" })
    .$type<AnalysisProgress>()
    .notNull()
    .default({ step: "queued", pct: 0 }),
  stats: text("stats", { mode: "json" }).$type<Record<string, unknown> | null>(),
  error: text("error"),
  createdAt: createdAt(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
});

export type ScoreBreakdown = Record<string, number>;

export const analysisMatches = sqliteTable(
  "analysis_matches",
  {
    analysisId: text("analysis_id")
      .notNull()
      .references(() => analyses.id, { onDelete: "cascade" }),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    score: real("score").notNull(),
    breakdown: text("breakdown", { mode: "json" }).$type<ScoreBreakdown>().notNull(),
    matchType: text("match_type").$type<"competitor" | "peer" | "complement" | "selected">().notNull(),
    distanceM: real("distance_m").notNull(),
  },
  (t) => [primaryKey({ columns: [t.analysisId, t.businessId] })],
);

export type InsightAction = { step: string; effort: "S" | "M" | "L"; expectedImpact: string };

export const insights = sqliteTable(
  "insights",
  {
    id: id(),
    analysisId: text("analysis_id")
      .notNull()
      .references(() => analyses.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"gap" | "opportunity" | "threat" | "partnership" | "benchmark">().notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    actions: text("actions", { mode: "json" }).$type<InsightAction[]>().notNull(),
    impact: integer("impact").notNull(),
    confidence: text("confidence").$type<"low" | "medium" | "high">().notNull(),
    businessIds: text("business_ids", { mode: "json" }).$type<string[]>().notNull(),
    evidenceIds: text("evidence_ids", { mode: "json" }).$type<string[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("insights_analysis").on(t.analysisId)],
);

export type JobStatus = "queued" | "running" | "done" | "error" | "blocked";

export const jobs = sqliteTable(
  "jobs",
  {
    id: id(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: integer("run_after", { mode: "timestamp_ms" }).notNull(),
    lockedAt: integer("locked_at", { mode: "timestamp_ms" }),
    error: text("error"),
    result: text("result", { mode: "json" }).$type<Record<string, unknown> | null>(),
    dedupeKey: text("dedupe_key"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("jobs_status_run_after").on(t.status, t.runAfter), index("jobs_dedupe").on(t.dedupeKey)],
);

export type Provider = "tavily" | "claude" | "google" | "overture" | "osm";

export const apiUsage = sqliteTable(
  "api_usage",
  {
    id: id(),
    provider: text("provider").$type<Provider>().notNull(),
    operation: text("operation").notNull(),
    credits: real("credits").notNull().default(0),
    calls: integer("calls").notNull().default(1),
    model: text("model"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    ref: text("ref"),
    createdAt: createdAt(),
  },
  (t) => [index("api_usage_provider_created").on(t.provider, t.createdAt)],
);

/** What a point in an AI comparison rests on: a web page Tavily found, or one of the two profiles. */
export type ComparisonSource = { label: string; url?: string; evidenceId?: string };
export type ComparisonPoint = { text: string; sources: ComparisonSource[] };
export type PairComparison = {
  headline: string;
  relationship: "competitor" | "partner" | "supplier" | "customer" | "peer" | "unrelated";
  similarities: ComparisonPoint[];
  differences: ComparisonPoint[];
  theirMoves: ComparisonPoint[];
  opportunities: Array<ComparisonPoint & { title: string }>;
};

/**
 * Cached Claude results for the network page, generated on demand: "pair" compares a business with one
 * other business; "no_tavily" is the profile Claude writes from the map listing alone (no web evidence).
 */
export const aiResults = sqliteTable(
  "ai_results",
  {
    id: id(),
    kind: text("kind").$type<"pair" | "no_tavily" | "network">().notNull(),
    businessId: text("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    otherBusinessId: text("other_business_id").references(() => businesses.id, { onDelete: "cascade" }),
    result: text("result", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    model: text("model").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("ai_results_lookup").on(t.kind, t.businessId, t.otherBusinessId)],
);
