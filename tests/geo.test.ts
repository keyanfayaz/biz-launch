import { describe, expect, it } from "vitest";
import { bboxAround, haversineM, milesToMeters } from "@/lib/geo";

describe("geo", () => {
  it("measures distances on the sphere", () => {
    // Austin Capitol → UT Tower is about 1.25 km.
    const d = haversineM({ lat: 30.2747, lng: -97.7404 }, { lat: 30.2861, lng: -97.7394 });
    expect(d).toBeGreaterThan(1_200);
    expect(d).toBeLessThan(1_300);
    expect(haversineM({ lat: 1, lng: 2 }, { lat: 1, lng: 2 })).toBe(0);
  });

  it("builds a bounding box that contains the whole circle", () => {
    const c = { lat: 30.25, lng: -97.75 };
    const r = 1_500;
    const bb = bboxAround(c, r);
    for (const p of [
      { lat: bb.maxLat, lng: c.lng },
      { lat: bb.minLat, lng: c.lng },
      { lat: c.lat, lng: bb.maxLng },
      { lat: c.lat, lng: bb.minLng },
    ]) {
      expect(haversineM(c, p)).toBeGreaterThanOrEqual(r - 1);
    }
  });

  it("converts miles", () => {
    expect(Math.round(milesToMeters(1))).toBe(1609);
  });
});
