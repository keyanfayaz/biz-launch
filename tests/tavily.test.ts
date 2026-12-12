import { describe, expect, it } from "vitest";
import { pickSitePages } from "@/lib/enrich/collect";
import { lookbackStartDate } from "@/lib/tavily";

describe("tavily helpers", () => {
  it("limits web searches to the last N years", () => {
    expect(lookbackStartDate(3, new Date("2026-12-12T10:00:00Z"))).toBe("2023-12-12");
    expect(lookbackStartDate(1, new Date("2024-02-29T10:00:00Z"))).toMatch(/^2023-0(2-28|3-01)$/);
  });

  it("picks a business's most useful pages on its own site", () => {
    const pages = pickSitePages("https://medici.example", [
      "https://medici.example/",
      "https://medici.example/our-story",
      "https://medici.example/menu",
      "https://medici.example/cart",
      "https://medici.example/careers",
      "https://other.example/about",
      "https://medici.example/menu.pdf",
    ]);
    expect(pages[0]).toBe("https://medici.example");
    expect(pages).toContain("https://medici.example/our-story");
    expect(pages).toContain("https://medici.example/menu");
    expect(pages).toContain("https://medici.example/careers");
    expect(pages).not.toContain("https://medici.example/cart");
    expect(pages).not.toContain("https://other.example/about");
    expect(pages.length).toBeLessThanOrEqual(5);
  });
});
