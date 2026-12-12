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
  categories: ["services_and_business", "professional_service", "b2b_marketing_consultant"],
  naics: "541613",
  summary:
    "Biz Launch connects local businesses with each other and with the people who want what they sell. It introduces owners to the right partners, suppliers and customers nearby, sets up referrals, co-marketing and joint events, and helps them turn those connections into more sales.",
  offerings: [
    "business introductions",
    "partner matchmaking",
    "customer introductions",
    "referral partnerships",
    "co-marketing campaigns",
    "local networking events",
    "sales growth support",
  ],
  segments: ["local small businesses", "independent retailers", "restaurants and cafes", "service businesses"],
  attributes: ["local focus", "community building", "sales focused"],
};

function demoTags(): TagInput[] {
  const b = BIZ_LAUNCH;
  return [
    ...b.offerings.map((s) => ({ facet: "offering" as const, slug: slugify(s), label: s })),
    ...b.segments.map((s) => ({ facet: "segment" as const, slug: slugify(s), label: s })),
    ...b.attributes.map((s) => ({ facet: "attribute" as const, slug: slugify(s), label: s })),
    { facet: "model" as const, slug: "b2b" },
  ];
}

/** Creates Biz Launch and its profile if they're missing. Never overwrites edits made in the app. */
export async function ensureDemoBusiness(): Promise<boolean> {
  const [existing] = await db.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, DEMO_BUSINESS_ID));
  if (existing) return false;
  const now = new Date();
  const b = BIZ_LAUNCH;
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
    await setTierTags(tx, new TagCache(tx), DEMO_BUSINESS_ID, "user", demoTags());
  });
  return true;
}

/** Puts Biz Launch's description, categories and tags back to the owners' version above (replaces in-app edits). */
export async function resetDemoProfile(): Promise<void> {
  const b = BIZ_LAUNCH;
  await db.transaction(async (tx) => {
    await tx
      .update(businesses)
      .set({ primaryCategory: b.primaryCategory, categories: b.categories, naics: b.naics, updatedAt: new Date() })
      .where(eq(businesses.id, DEMO_BUSINESS_ID));
    await tx
      .update(profiles)
      .set({ summary: b.summary, offerings: b.offerings, customerSegments: b.segments, attributes: b.attributes, ownerEdited: true })
      .where(eq(profiles.businessId, DEMO_BUSINESS_ID));
    await setTierTags(tx, new TagCache(tx), DEMO_BUSINESS_ID, "user", demoTags());
  });
}
