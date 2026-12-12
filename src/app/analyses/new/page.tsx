import type { Metadata } from "next";
import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import NewAnalysis from "./new-analysis";

export const metadata: Metadata = { title: "New analysis · Local Business Intel" };

export default function Page({ searchParams }: { searchParams: Promise<{ base?: string; with?: string; type?: string }> }) {
  return (
    <Suspense fallback={<Spinner label="Loading…" />}>
      <NewAnalysis searchParams={searchParams} />
    </Suspense>
  );
}
