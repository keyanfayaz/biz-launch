import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { businesses } from "@/db/schema";
import { helpersFor } from "@/lib/helpers";

const base = { lat: 30.25574, lng: -97.76249 };
const north = (m: number) => ({ lat: base.lat + m / 111_320, lng: base.lng });

async function add(name: string, m: number, categories: string[], extra: Partial<typeof businesses.$inferInsert> = {}) {
  const [b] = await db
    .insert(businesses)
    .values({
      name,
      nameNorm: name.toLowerCase(),
      ...north(m),
      coordsSource: "osm",
      primaryCategory: categories[0] ?? null,
      categories,
      lastSeenAt: new Date(),
      ...extra,
    })
    .returning();
  return b.id;
}

let cafeId = "";
let bakeryId = "";
beforeAll(async () => {
  await runMigrations();
  cafeId = await add("Test Coffee", 0, ["coffee_shop"], { naics: "722515", isMine: true });
  bakeryId = await add("Test Bakery", 0, ["bakery"], { naics: "311811" });
  await add("Corner Bakery Co", 300, ["bakery"], { naics: "311811" });
  await add("Bean Roasting Co", 200, ["coffee_shop"], { naics: "722515" });
  await add("Loud Marketing", 150, ["professional_service", "marketing_agency"]);
  await add("Big Print Chain", 100, ["printing_service"], { isChain: true });
  await add("Local Print Shop", 400, ["printing_service"]);
  await add("Far Away Signs", 5_000, ["sign_making"]);
  await add("Closed Books CPA", 120, ["accountant"], { status: "possibly_closed" });
  await add("Another Cafe", 50, ["coffee_shop"], { naics: "722515" });
});

const names = (g: { items: Array<{ name: string }> } | undefined) => (g?.items ?? []).map((i) => i.name);

describe("businesses that can help you", () => {
  it("groups nearby helpers by need, suppliers first for a food business", async () => {
    const { groups } = await helpersFor(cafeId, 1_000);
    expect(groups[0].key).toBe("suppliers");
    const by = new Map(groups.map((g) => [g.key, g]));
    // Bakeries supply a cafe; another cafe (or a roaster) is a competitor, not a supplier.
    expect(names(by.get("suppliers"))).toEqual(["Test Bakery", "Corner Bakery Co"]);
    expect(names(by.get("marketing"))).toEqual(["Loud Marketing"]);
    // Independents before chains; nothing outside the radius; nothing possibly closed.
    expect(names(by.get("print"))).toEqual(["Local Print Shop", "Big Print Chain"]);
    expect(by.has("finance")).toBe(false);
    expect(groups.flatMap((g) => g.items).some((i) => i.name === "Far Away Signs")).toBe(false);
  });

  it("shows coffee roasters as suppliers to a bakery, with a reason", async () => {
    const { groups } = await helpersFor(bakeryId, 1_000);
    const suppliers = groups.find((g) => g.key === "suppliers");
    const roaster = suppliers?.items.find((i) => i.name === "Bean Roasting Co");
    expect(roaster?.kind).toBe("coffee_roaster");
    expect(roaster?.why).toMatch(/beans/i);
    expect(names(suppliers)).not.toContain("Another Cafe");
  });

  it("never lists the business itself", async () => {
    const { groups } = await helpersFor(bakeryId, 1_000);
    expect(groups.flatMap((g) => g.items).some((i) => i.id === bakeryId)).toBe(false);
  });
});
