import { describe, expect, it } from "vitest";
import {
  distinctiveTokens,
  domainOf,
  jaroWinkler,
  nameSimilarity,
  normalizeName,
  normalizePhone,
  rareTokenInDomain,
  sharesRareToken,
  stripBranch,
  tokenFrequency,
} from "@/lib/resolve/normalize";

describe("normalize", () => {
  it("normalizes names", () => {
    expect(normalizeName("The Café Olé, LLC")).toBe("cafe ole");
    expect(normalizeName("Jo's Coffee & Co.")).toBe("jos coffee and");
  });

  it("extracts registrable-looking domains and ignores social/aggregator hosts", () => {
    expect(domainOf("https://www.CaffeMedici.com/about")).toBe("caffemedici.com");
    expect(domainOf("caffemedici.com")).toBe("caffemedici.com");
    expect(domainOf("https://www.facebook.com/somecafe")).toBeNull();
    expect(domainOf("https://order.toasttab.com/x")).toBeNull();
    expect(domainOf(null)).toBeNull();
  });

  it("normalizes US phone numbers to E.164", () => {
    expect(normalizePhone("(512) 445-7212")).toBe("+15124457212");
    expect(normalizePhone("+1 512 445 7212")).toBe("+15124457212");
    expect(normalizePhone("1-512-445-7212")).toBe("+15124457212");
    expect(normalizePhone("123")).toBeNull();
  });

  it("computes Jaro-Winkler", () => {
    expect(jaroWinkler("martha", "marhta")).toBeCloseTo(0.961, 2);
    expect(jaroWinkler("abc", "abc")).toBe(1);
    expect(jaroWinkler("", "abc")).toBe(0);
  });

  it("strips branch suffixes", () => {
    expect(stripBranch("Medici Roasting - South Lamar")).toBe("Medici Roasting");
    expect(stripBranch("Jo's Coffee – South Congress")).toBe("Jo's Coffee");
    expect(stripBranch("Chuy's (Barton Springs)")).toBe("Chuy's");
  });

  it("scores same-business names high and lookalikes low", () => {
    expect(nameSimilarity("Jo's Coffee – South Congress", "Jo's Coffee")).toBe(1);
    expect(nameSimilarity("Aba", "Aba Austin")).toBeGreaterThanOrEqual(0.88);
    expect(nameSimilarity("Starbucks", "Starbucks Coffee")).toBeGreaterThanOrEqual(0.88);
    // Shared long prefix, different businesses.
    expect(nameSimilarity("South Congress Hotel Lobby Bar", "South Congress Books")).toBeLessThan(0.88);
    // Street name contained as a suffix is not the same business.
    expect(nameSimilarity("StretchLab South Lamar", "South Lamar")).toBeLessThan(0.88);
    expect(nameSimilarity("Western Union", "7-Eleven")).toBeLessThanOrEqual(0.5);
  });

  it("finds a rare name word used as the other business's domain", () => {
    const df = tokenFrequency(["Carpenter Coffee Bar", "Hot L Coffee", "White Tiger", "Tigers Den"]);
    expect(rareTokenInDomain("Carpenter Coffee Bar", "carpenterhotel.com", df)).toBe(true);
    expect(rareTokenInDomain("White Tiger", "tigersdenatx.com", df)).toBe(false);
    expect(rareTokenInDomain("Carpenter Coffee Bar", null, df)).toBe(false);
  });

  it("finds identifying words and rare shared words", () => {
    expect(distinctiveTokens("Caffe Medici")).toEqual(["medici"]);
    const df = tokenFrequency(["Caffe Medici", "Medici Roasting - South Lamar", "Rebel Wings", "Wings & Things", "Wing Zone Wings"]);
    expect(sharesRareToken("Caffe Medici", "Medici Roasting", df)).toBe(true);
    expect(sharesRareToken("Rebel Wings", "Wings & Things", df)).toBe(false);
  });
});
