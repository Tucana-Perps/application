import type { Metadata } from "next";
import { Pools } from "@/components/pools";

export const metadata: Metadata = { title: "Pools · PriceLand" };

export default function PoolsPage() {
  return <Pools />;
}
