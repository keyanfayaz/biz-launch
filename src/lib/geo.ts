export type LatLng = { lat: number; lng: number };
export type BBox = { minLat: number; maxLat: number; minLng: number; maxLng: number };

const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in meters. */
export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Bounding box that fully contains the circle (center, radiusM). */
export function bboxAround(center: LatLng, radiusM: number): BBox {
  const dLat = (radiusM / EARTH_RADIUS_M) * (180 / Math.PI);
  const cos = Math.max(0.000001, Math.cos(toRad(center.lat)));
  const dLng = dLat / cos;
  return {
    minLat: center.lat - dLat,
    maxLat: center.lat + dLat,
    minLng: center.lng - dLng,
    maxLng: center.lng + dLng,
  };
}

export const MILES_TO_M = 1609.344;
export const milesToMeters = (mi: number) => mi * MILES_TO_M;
export const metersToMiles = (m: number) => m / MILES_TO_M;
