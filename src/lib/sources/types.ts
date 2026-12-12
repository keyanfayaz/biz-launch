import type { SourceName } from "@/db/schema";

/** A place record from any source, before it is merged into the canonical `businesses` table. */
export type PlaceCandidate = {
  source: SourceName;
  sourceId: string;
  name: string;
  lat: number;
  lng: number;
  address?: string | null;
  city?: string | null;
  region?: string | null;
  postcode?: string | null;
  country?: string | null;
  website?: string | null;
  phone?: string | null;
  /** Canonical (Overture basic_category) category. */
  category?: string | null;
  /** Category hierarchy, broadest first. */
  categories?: string[];
  naics?: string | null;
  brand?: string | null;
  isChain?: boolean;
  status?: "active" | "possibly_closed" | "closed";
  /** Light-tier attribute/channel tags from the source. */
  attributes?: Array<{ facet: "attribute" | "channel"; slug: string }>;
  /** Raw payload, stored only when the source's terms allow it. */
  raw?: Record<string, unknown> | null;
  /** Source-row expiry (Google coordinates: 30 days). */
  expiresAt?: Date | null;
  /** Where the coordinates came from, when not from `source` itself (e.g. a web find located via Google). */
  coordsFrom?: SourceName;
};
