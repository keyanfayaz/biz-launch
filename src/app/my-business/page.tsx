import type { Metadata } from "next";
import MyBusiness from "./my-business";

export const metadata: Metadata = { title: "My business · Biz Launch" };

export default function Page() {
  return <MyBusiness />;
}
