/**
 * "Businesses that can help you": nearby businesses that sell to businesses like yours (marketing,
 * printing, suppliers, venues, delivery, accounting, IT), grouped by the need they cover.
 * Static rules over the stored categories, so it costs nothing to run.
 */
import { and, between, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { businesses, profiles } from "@/db/schema";
import { bboxAround, haversineM } from "@/lib/geo";

export type HelperGroupKey = "suppliers" | "marketing" | "design" | "print" | "events" | "delivery" | "finance" | "tech";

type Group = {
  key: HelperGroupKey;
  label: string;
  /** One line on how this kind of business helps; {kind} is the base business's kind. */
  help: string;
  categories: string[];
};

const GROUPS: Record<HelperGroupKey, Group> = {
  suppliers: {
    key: "suppliers",
    label: "Suppliers and wholesale",
    help: "Ingredients, stock and supplies bought locally, with shorter lead times.",
    categories: [
      "wholesaler",
      "supplier_or_distributor",
      "restaurant_wholesale",
      "food_beverage_distributor",
      "tea_wholesaler",
      "farm",
      "urban_farm",
      "cleaning_products_supplier",
      "propane_supplier",
    ],
  },
  marketing: {
    key: "marketing",
    label: "Marketing and advertising",
    help: "Local ads, social media and PR that bring new customers in.",
    categories: [
      "marketing_agency",
      "advertising_agency",
      "b2b_advertising_and_marketing_service",
      "b2b_marketing_consultant",
      "internet_marketing_service",
      "media_agency",
      "public_relations",
    ],
  },
  design: {
    key: "design",
    label: "Design, web and photography",
    help: "Logo, menu and packaging design, a better website, and product photos.",
    categories: ["graphic_designer", "web_designer", "photography_service", "event_photography_service", "video_film_production"],
  },
  print: {
    key: "print",
    label: "Printing and signs",
    help: "Menus, flyers, labels, branded shirts and storefront signs.",
    categories: ["printing_service", "print_media", "screen_printing_service", "t_shirt_printing_service", "sign_making"],
  },
  events: {
    key: "events",
    label: "Event venues and planners",
    help: "Pop-ups, catering orders and events to sell at or sponsor.",
    categories: [
      "event_venue",
      "party_and_event_planning",
      "festival_venue",
      "music_venue",
      "performing_arts_venue",
      "theatre_venue",
      "event_technology_service",
    ],
  },
  delivery: {
    key: "delivery",
    label: "Delivery and shipping",
    help: "Local delivery and shipping for online and catering orders.",
    categories: ["shipping_or_delivery_service", "courier_and_delivery_service", "food_delivery_service", "shipping_center"],
  },
  finance: {
    key: "finance",
    label: "Accounting, tax and insurance",
    help: "Bookkeeping, taxes, payroll, business insurance and banking.",
    categories: ["accountant", "tax_service", "insurance_agency", "bank_or_credit_union"],
  },
  tech: {
    key: "tech",
    label: "IT and software",
    help: "POS and Wi-Fi support, online ordering, and website upkeep.",
    categories: ["it_service_and_computer_repair", "software_development"],
  },
};

/** Which needs come first, by industry (2-digit NAICS sector). */
function groupOrder(naics: string | null): HelperGroupKey[] {
  const sector = naics?.slice(0, 2) ?? "";
  if (["72", "31", "11"].includes(sector) || naics?.startsWith("445"))
    return ["suppliers", "marketing", "print", "events", "delivery", "design", "finance", "tech"];
  if (["44", "45"].includes(sector)) return ["suppliers", "marketing", "design", "print", "delivery", "finance", "tech", "events"];
  return ["marketing", "design", "finance", "tech", "print", "events", "delivery", "suppliers"];
}

const isFood = (naics: string | null) => Boolean(naics && (naics.startsWith("72") || naics.startsWith("311") || naics.startsWith("445")));

export type Helper = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  distanceM: number;
  address: string | null;
  websiteUrl: string | null;
  isChain: boolean;
  kind: string | null;
  why: string;
  summary: string | null;
};
export type HelperGroup = { key: HelperGroupKey; label: string; help: string; total: number; items: Helper[] };

export async function helpersFor(businessId: string, radiusM: number, perGroup = 8): Promise<{ groups: HelperGroup[] }> {
  const [base] = await db.select().from(businesses).where(eq(businesses.id, businessId));
  if (!base) throw new Error("Business not found");
  const bb = bboxAround(base, radiusM);
  const rows = await db
    .select({ b: businesses, summary: profiles.summary })
    .from(businesses)
    .leftJoin(profiles, eq(profiles.businessId, businesses.id))
    .where(
      and(
        between(businesses.lat, bb.minLat, bb.maxLat),
        between(businesses.lng, bb.minLng, bb.maxLng),
        eq(businesses.status, "active"),
        eq(businesses.isMine, false),
      ),
    );

  const food = isFood(base.naics);
  const baseCats = new Set([base.primaryCategory, ...base.categories].filter(Boolean) as string[]);
  const out = new Map<HelperGroupKey, Helper[]>();
  for (const { b, summary } of rows) {
    const d = haversineM(base, b);
    if (d > radiusM) continue;
    const cats = new Set([b.primaryCategory, ...b.categories].filter(Boolean) as string[]);
    for (const g of Object.values(GROUPS)) {
      let kind = g.categories.find((c) => cats.has(c)) ?? null;
      let why = g.help;
      // Food businesses also buy from each other: bakeries supply cafes, roasters supply bakeries.
      if (!kind && g.key === "suppliers" && food) {
        if (cats.has("bakery") && !baseCats.has("bakery")) {
          kind = "bakery";
          why = "Wholesale pastries and bread you could sell, or co-branded items.";
        } else if (/roast/i.test(b.name) && (cats.has("coffee_shop") || cats.has("cafe")) && !baseCats.has("coffee_shop")) {
          kind = "coffee_roaster";
          why = "Wholesale beans and espresso for your counter, often with training.";
        }
      }
      if (!kind) continue;
      const list = out.get(g.key) ?? [];
      list.push({
        id: b.id,
        name: b.name,
        lat: b.lat,
        lng: b.lng,
        distanceM: d,
        address: b.address,
        websiteUrl: b.websiteUrl,
        isChain: b.isChain,
        kind,
        why,
        summary: summary ?? null,
      });
      out.set(g.key, list);
    }
  }

  const groups = groupOrder(base.naics)
    .map((k) => {
      const items = (out.get(k) ?? []).sort((x, y) => Number(x.isChain) - Number(y.isChain) || x.distanceM - y.distanceM);
      return { key: k, label: GROUPS[k].label, help: GROUPS[k].help, total: items.length, items: items.slice(0, perGroup) };
    })
    .filter((g) => g.total > 0);
  return { groups };
}
