import { connection } from "next/server";
import { handle, num } from "@/lib/http";
import { findPlaces } from "@/lib/my-business";

export const GET = handle(async (req: Request) => {
  await connection();
  const u = new URL(req.url);
  const lat = num(u.searchParams.get("lat"));
  const lng = num(u.searchParams.get("lng"));
  const near = lat != null && lng != null ? { lat, lng } : undefined;
  return Response.json({ results: await findPlaces(u.searchParams.get("q") ?? "", near) });
});
