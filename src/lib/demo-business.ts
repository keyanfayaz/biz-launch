import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { businesses, profiles } from "@/db/schema";
import { normalizeName } from "./resolve/normalize";
import { TagCache, setTierTags, slugify, type TagInput } from "./taxonomy/tags";
import { DEMO_BUSINESS_ID } from "./demo";

/**
 * Biz Launch, the demo's own business, as its owners describe it. It isn't in the map data and has no web
 * presence to enrich yet, so its profile is owner-provided (never overwritten by enrichment) and it has no
 * street address: it sits at the center of the Austin demo area.
 */
const BIZ_LAUNCH = {
  name: "Biz Launch",
  lat: 30.25,
  lng: -97.75,
  city: "Austin",
  region: "TX",
  country: "US",
  primaryCategory: "professional_service",
  categories: ["services_and_business", "professional_service", "b2b_marketing_consultant", "software_development"],
  naics: "541613",
  summary:
    "Biz Launch helps local businesses connect with each other and find customers. It maps the businesses around you into a relationship graph of competitors, partners, suppliers and potential customers, profiles them from the open web, and suggests concrete ways to work together.",
  offerings: [
    "business relationship graph",
    "customer discovery",
    "partner matching",
    "competitor analysis",
    "local market insights",
    "business networking",
  ],
  segments: ["local small businesses", "independent retailers", "restaurants and cafes", "service businesses"],
  attributes: ["local focus", "ai insights", "relationship graph"],
};

/** Creates Biz Launch and its profile if they're missing. Never overwrites edits made in the app. */
export async function ensureDemoBusiness(): Promise<boolean> {
  const [existing] = await db.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, DEMO_BUSINESS_ID));
  if (existing) return false;
  const now = new Date();
  const b = BIZ_LAUNCH;
  const tagInput: TagInput[] = [
    ...b.offerings.map((s) => ({ facet: "offering" as const, slug: slugify(s), label: s })),
    ...b.segments.map((s) => ({ facet: "segment" as const, slug: slugify(s), label: s })),
    ...b.attributes.map((s) => ({ facet: "attribute" as const, slug: slugify(s), label: s })),
    { facet: "model" as const, slug: "b2b" },
  ];
  await db.transaction(async (tx) => {
    await tx
      .insert(businesses)
      .values({
        id: DEMO_BUSINESS_ID,
        name: b.name,
        nameNorm: normalizeName(b.name),
        lat: b.lat,
        lng: b.lng,
        coordsSource: "user",
        city: b.city,
        region: b.region,
        country: b.country,
        primaryCategory: b.primaryCategory,
        categories: b.categories,
        naics: b.naics,
        profileTier: "deep",
        isMine: true,
        lastSeenAt: now,
      })
      .onConflictDoNothing();
    await tx
      .insert(profiles)
      .values({
        businessId: DEMO_BUSINESS_ID,
        summary: b.summary,
        offerings: b.offerings,
        customerSegments: b.segments,
        priceTier: null,
        businessModel: "b2b",
        channels: [],
        attributes: b.attributes,
        strengths: [],
        complaints: [],
        signals: { hiring: false, expanding: false, recentNews: [] },
        employeeMin: null,
        employeeMax: null,
        ownership: "independent",
        yearFounded: null,
        revenue: { kind: "unknown", band: null, confidence: null, rationale: "Provided by the owners; no revenue figure yet.", evidenceIds: [] },
        revenueBand: null,
        revenueKind: "unknown",
        model: "owner",
        contentHash: "",
        ownerEdited: true,
        enrichedAt: now,
      })
      .onConflictDoNothing();
    await setTierTags(tx, new TagCache(tx), DEMO_BUSINESS_ID, "user", tagInput);
  });
  return true;
}
