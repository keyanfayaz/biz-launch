import type { Metadata } from "next";
import MyBusiness from "./my-business";

export const metadata: Metadata = { title: "My business · Local Business Intel" };

export default function Page() {
  return <MyBusiness />;
}
