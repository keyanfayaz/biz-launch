import { describe, expect, it } from "vitest";
import { isBusinessCategory, naicsFor, osmAttributes, osmCategory } from "@/lib/taxonomy/categories";

describe("taxonomy", () => {
  it("maps OSM tags onto canonical categories", () => {
    expect(osmCategory({ amenity: "cafe", name: "x" })).toBe("coffee_shop");
    expect(osmCategory({ shop: "bicycle" })).toBe("sporting_goods_store");
    expect(osmCategory({ shop: "something_odd" })).toBe("specialty_store");
    expect(osmCategory({ office: "lawyer" })).toBe("attorney_or_law_firm");
    expect(osmCategory({ highway: "bus_stop" })).toBeNull();
  });

  it("excludes non-business places", () => {
    expect(isBusinessCategory("coffee_shop", "food_and_drink")).toBe(true);
    expect(isBusinessCategory("park", "sports_and_recreation")).toBe(false);
    expect(isBusinessCategory("government_office", "community_and_government")).toBe(false);
    expect(isBusinessCategory(null)).toBe(false);
  });

  it("assigns NAICS codes, falling back to the category root", () => {
    expect(naicsFor("coffee_shop")).toBe("722515");
    expect(naicsFor("some_new_category", "food_and_drink")).toBe("722511");
    expect(naicsFor("unknown")).toBeNull();
  });

  it("uses the most specific category on the business's own path", () => {
    expect(naicsFor("casual_eatery", "food_and_drink", ["food_and_drink", "casual_eatery", "bakery"])).toBe("311811");
    expect(naicsFor("professional_service", "services_and_business", ["services_and_business", "professional_service", "marketing_agency"])).toBe("541810");
    // A path that doesn't contain the category belongs to another record: ignore it.
    expect(naicsFor("media_service", "health_care", ["health_care"])).toBe("541810");
  });

  it("turns OSM tags into attribute/channel tags", () => {
    const t = osmAttributes({ outdoor_seating: "yes", takeaway: "yes", cuisine: "coffee_shop;donut", wheelchair: "no" });
    expect(t).toContainEqual({ facet: "attribute", slug: "outdoor_seating" });
    expect(t).toContainEqual({ facet: "channel", slug: "takeout" });
    expect(t).toContainEqual({ facet: "attribute", slug: "cuisine_donut" });
    expect(t).not.toContainEqual({ facet: "attribute", slug: "wheelchair_accessible" });
  });
});
