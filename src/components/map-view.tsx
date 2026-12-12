"use client";

import { AdvancedMarker, APIProvider, Map, Pin } from "@vis.gl/react-google-maps";
import { useRouter } from "next/navigation";

export const MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? "";

export type MapPoint = { id: string; name: string; lat: number; lng: number; mine?: boolean; selected?: boolean; deep?: boolean };

/** Google map of businesses (Google's terms require a Google map for Google content). */
export function MapView({ center, points, radiusM }: { center: { lat: number; lng: number }; points: MapPoint[]; radiusM: number }) {
  const router = useRouter();
  if (!MAPS_KEY) return null;
  const zoom = Math.max(11, Math.min(17, Math.round(15 - Math.log2(radiusM / 800))));
  return (
    <APIProvider apiKey={MAPS_KEY}>
      <Map
        key={`${center.lat},${center.lng},${zoom}`}
        defaultCenter={center}
        defaultZoom={zoom}
        mapId="DEMO_MAP_ID"
        gestureHandling="cooperative"
        className="h-[420px] w-full overflow-hidden rounded-lg border border-zinc-200"
      >
        {points.map((p) => (
          <AdvancedMarker key={p.id} position={p} title={p.name} onClick={() => router.push(`/businesses/${p.id}`)}>
            <Pin
              background={p.mine ? "#18181b" : p.selected ? "#0284c7" : p.deep ? "#059669" : "#a1a1aa"}
              borderColor="#ffffff"
              glyphColor="#ffffff"
              scale={p.mine ? 1.2 : 0.8}
            />
          </AdvancedMarker>
        ))}
      </Map>
    </APIProvider>
  );
}
