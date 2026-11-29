"use client";

import { AlertTriangle } from "lucide-react";
import { shortAddress } from "@/lib/format";
import { useChainStatus } from "@/lib/hooks";
import { publicEnv } from "@/lib/env";

/** Honest empty state: says plainly when the program has no Config on this cluster (or RPC is down). */
export function ChainStatusNotice() {
  const { data: status } = useChainStatus();
  if (!status || (status.initialized && !status.paused)) return null;
  const text =
    status.rpc === "unreachable"
      ? "Cannot reach the devnet RPC. Showing nothing until it answers."
      : !status.initialized
        ? `Program not initialized on this cluster (program ${shortAddress(publicEnv.programId, 4, 4)} has no Config account). No land, bids or pools exist yet.`
        : "The program is paused by its admin. Bids are disabled; refunds can still be withdrawn.";
  return (
    <div role="status" className="mb-4 flex items-start gap-2 rounded-md border border-live/40 bg-live-dim/40 px-3 py-2 text-sm">
      <AlertTriangle className="text-live mt-0.5 size-4 shrink-0" />
      <span>{text}</span>
    </div>
  );
}
