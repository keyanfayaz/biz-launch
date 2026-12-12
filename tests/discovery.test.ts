import { describe, expect, it } from "vitest";
import { cityFromAddress, cityOf } from "@/lib/discovery";

describe("city for web searches", () => {
  it("reads the city from a formatted address", () => {
    expect(cityFromAddress("1100 S Lamar Blvd, Austin, TX 78704, USA")).toBe("Austin, TX");
    expect(cityFromAddress("200 Congress Ave, Austin, TX 78701")).toBe("Austin, TX");
    expect(cityFromAddress("Austin")).toBeNull();
    expect(cityFromAddress(null)).toBeNull();
  });

  it("prefers stored city/region fields", () => {
    expect(cityOf({ city: "Austin", region: "TX", address: "x" })).toBe("Austin, TX");
    expect(cityOf({ city: "Austin", region: "US-TX", address: "x" })).toBe("Austin, TX");
    expect(cityOf({ city: null, region: null, address: "1 Main St, Round Rock, TX 78664, USA" })).toBe("Round Rock, TX");
  });
});
