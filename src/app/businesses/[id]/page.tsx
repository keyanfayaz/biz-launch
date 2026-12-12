import type { Metadata } from "next";
import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import BusinessView from "./business-view";

export const metadata: Metadata = { title: "Business · Local Business Intel" };

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Spinner label="Loading…" />}>
      <BusinessView params={params} />
    </Suspense>
  );
}
