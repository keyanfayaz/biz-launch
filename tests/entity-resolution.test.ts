import { describe, expect, it } from "vitest";
import { compatibleCategories, findMatch } from "@/lib/resolve/entity-resolution";
import { tokenFrequency } from "@/lib/resolve/normalize";

const at = (lat: number, lng: number) => ({ lat, lng });
const base = at(30.25574, -97.76249);
const north = (m: number) => ({ lat: base.lat + m / 111_320, lng: base.lng });

function rec(id: string, name: string, pos: { lat: number; lng: number }, extra: Partial<{ category: string; domain: string; phone: string }> = {}) {
  return { id, name, nameNorm: name.toLowerCase(), lat: pos.lat, lng: pos.lng, category: extra.category ?? null, domain: extra.domain ?? null, phone: extra.phone ?? null };
}

describe("findMatch", () => {
  it("matches the same name nearby, not far away", () => {
    const near = [rec("a", "Jo's Coffee", north(40), { category: "coffee_shop" })];
    expect(findMatch({ name: "Jo's Coffee", ...base, category: "coffee_shop" }, near)?.id).toBe("a");
    const far = [rec("a", "Jo's Coffee", north(400), { category: "coffee_shop" })];
    expect(findMatch({ name: "Jo's Coffee", ...base, category: "coffee_shop" }, far)).toBeNull();
  });

  it("matches renamed listings that share a rare word and category (Caffe Medici / Medici Roasting)", () => {
    const idx = [rec("m", "Caffe Medici", north(12), { category: "coffee_shop", domain: "caffemedici.com" })];
    const df = tokenFrequency(["Caffe Medici", "Medici Roasting - South Lamar"]);
    const c = { name: "Medici Roasting - South Lamar", ...base, category: "coffee_shop" };
    expect(findMatch(c, idx)).toBeNull(); // needs the area's word frequencies
    expect(findMatch(c, idx, df)?.id).toBe("m");
  });

  it("matches an alias whose rare word is the other's website (Carpenter Coffee Bar / Hot L Coffee)", () => {
    const idx = [rec("h", "Hot L Coffee", north(22), { category: "coffee_shop", domain: "carpenterhotel.com" })];
    const df = tokenFrequency(["Hot L Coffee", "Carpenter Coffee Bar", "Carpenter Hotel"]);
    expect(findMatch({ name: "Carpenter Coffee Bar", ...base, category: "coffee_shop" }, idx, df)?.id).toBe("h");
    // Different kind of business at the same address: no match.
    expect(findMatch({ name: "Carpenter Coffee Bar", ...base, category: "hotel" }, idx, df)).toBeNull();
  });

  it("does not merge sister businesses of different kinds (Ramen Tatsu-Ya / Tiki Tatsu-Ya)", () => {
    const idx = [rec("t", "Tiki Tatsu-Ya", north(10), { category: "bar" })];
    const df = tokenFrequency(["Tiki Tatsu-Ya", "Ramen Tatsu-Ya"]);
    expect(findMatch({ name: "Ramen Tatsu-Ya", ...base, category: "restaurant" }, idx, df)).toBeNull();
  });

  it("does not merge businesses that only share a phone line (Western Union inside 7-Eleven)", () => {
    const idx = [rec("s", "7-Eleven", north(0), { category: "convenience_store", phone: "+15125550100" })];
    expect(findMatch({ name: "Western Union", ...base, phone: "(512) 555-0100", category: "financial_service" }, idx)).toBeNull();
  });

  it("does not merge practitioners who share a firm name", () => {
    const idx = [rec("x", "Betsy Gallagher- Compass", north(5), { category: "real_estate_service" })];
    const df = tokenFrequency(["Betsy Gallagher- Compass", "Oldham Group-compass Real Estate"]);
    expect(findMatch({ name: "Oldham Group-compass Real Estate", ...base, category: "real_estate_service" }, idx, df)).toBeNull();
  });

  it("matches on website domain with a similar name", () => {
    const idx = [rec("d", "Bouldin Creek Café", north(90), { domain: "bouldincreekcafe.com", category: "restaurant" })];
    expect(findMatch({ name: "Bouldin Creek Cafe Austin", ...base, website: "https://www.bouldincreekcafe.com", category: "restaurant" }, idx)?.id).toBe("d");
  });

  it("treats categories in the same NAICS group as compatible", () => {
    expect(compatibleCategories("coffee_shop", "cafe")).toBe(true);
    expect(compatibleCategories("restaurant", "bar")).toBe(false);
    expect(compatibleCategories(null, "bar")).toBe(false);
  });
});
