import type { Metadata } from "next";
import Explore from "./explore";

export const metadata: Metadata = { title: "Explore · Local Business Intel" };

export default function Page() {
  return <Explore />;
}
