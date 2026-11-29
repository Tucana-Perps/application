import type { Metadata } from "next";
import { MyLand } from "@/components/my-land";

export const metadata: Metadata = { title: "My land · PriceLand" };

export default function MyLandPage() {
  return <MyLand />;
}
