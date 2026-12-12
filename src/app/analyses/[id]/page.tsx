import type { Metadata } from "next";
import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import AnalysisView from "./analysis-view";

export const metadata: Metadata = { title: "Analysis · Local Business Intel" };

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<Spinner label="Loading…" />}>
      <AnalysisView params={params} />
    </Suspense>
  );
}
