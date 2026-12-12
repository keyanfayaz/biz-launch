import type { Metadata } from "next";
import NetworkView from "./network-view";

export const metadata: Metadata = { title: "Network · Biz Launch" };

export default function Page() {
  return <NetworkView />;
}
