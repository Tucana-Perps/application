"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { lower } from "@/lib/bands";
import type { TxPreview, UserAction } from "@/lib/data/types";
import { formatDateTime, formatPrice, formatUsdc, shortAddress } from "@/lib/format";
import { useApp } from "@/lib/hooks";
import { DEVNET_PARAMS } from "@/lib/params";
import { periodStart } from "@/lib/rules";
import { explorerTxUrl } from "@/lib/solana-client";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

const ACTION_LABEL: Record<UserAction["type"], string> = {
  Bid: "Bid",
  Lock: "Lock auction",
  ClaimRent: "Claim rent",
  WithdrawRefund: "Withdraw refunds",
};

export function slotText(p: bigint, i: bigint) {
  const P = DEVNET_PARAMS;
  return `#${i} ${formatPrice(lower(i, P.bands), 0)}–${formatPrice(lower(i + 1n, P.bands), 0)} · ${formatDateTime(periodStart(P, p))}`;
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/60 py-1.5 last:border-0">
      <span className="label shrink-0">{k}</span>
      <span className="text-right font-mono text-[13px] tabular break-all">{children}</span>
    </div>
  );
}

/**
 * Security doc 5.1: every transaction is built in the app, simulated, then shown before signing:
 * action, slot, amount, maximum cost, fee payer, cluster. Mock mode applies it locally instead.
 */
export function TxReviewDialog({ action, onClose }: { action: UserAction | null; onClose: () => void }) {
  const { data, account } = useApp();
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const actionKey = action ? JSON.stringify(action, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) : "none";
  // A fresh build + simulation every time the dialog opens; never served from cache.
  const { data: preview, isFetching: loading, error } = useQuery<TxPreview>({
    queryKey: ["preview", account.address, actionKey],
    queryFn: () => data.preview(account.address!, action!),
    enabled: action !== null && account.address !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: false,
  });
  useEffect(() => {
    if (error) toast.error("Could not build the transaction", { description: String(error) });
  }, [error]);

  async function confirm() {
    if (!preview) return;
    setSending(true);
    try {
      const r = await data.execute(preview);
      await queryClient.invalidateQueries({ queryKey: ["pl"] });
      toast.success(`${ACTION_LABEL[preview.action.type]}: done`, {
        description: r.mode === "mock" ? "Applied locally (mock mode)." : "Confirmed on devnet.",
        action: r.signature ? { label: "Explorer", onClick: () => window.open(explorerTxUrl(r.signature!), "_blank", "noopener") } : undefined,
      });
      onClose();
    } catch (e) {
      toast.error("Transaction failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setSending(false);
    }
  }

  const sim = preview?.simulation;
  const a = preview?.action;

  return (
    <Dialog open={action !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Review {action ? ACTION_LABEL[action.type].toLowerCase() : ""}</DialogTitle>
          <DialogDescription>
            {data.kind === "mock"
              ? "Mock mode: this is simulated against the local game. Nothing is signed or sent."
              : "Simulated against devnet. Check it, then sign in your wallet."}
          </DialogDescription>
        </DialogHeader>

        {loading && (
          <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
            <Loader2 className="size-4 animate-spin" /> Building and simulating…
          </div>
        )}

        {preview && a && (
          <div className="rounded-md border border-border bg-background/50 px-3 py-1">
            <Row k="Action">{ACTION_LABEL[a.type]}</Row>
            {"p" in a && <Row k="Slot">{slotText(a.p, a.i)}</Row>}
            {preview.amount > 0n && <Row k="Amount">{formatUsdc(preview.amount, { decimals: 6, unit: true })}</Row>}
            {preview.maxCost !== null && <Row k="Max cost">{formatUsdc(preview.maxCost, { decimals: 6, unit: true })}</Row>}
            {preview.receive !== null && <Row k="You receive">{formatUsdc(preview.receive, { decimals: 6, unit: true })}</Row>}
            <Row k="Instructions">{preview.instructions.join(" + ")}</Row>
            <Row k="Fee payer">{shortAddress(preview.feePayer, 6, 6)}</Row>
            <Row k="Cluster">{preview.cluster}</Row>
            <Row k="Program">{preview.programId ? shortAddress(preview.programId, 6, 6) : "mock (none)"}</Row>
          </div>
        )}

        {sim && (
          <div
            className={
              sim.ok
                ? "flex items-start gap-2 rounded-md border border-up/40 bg-up/5 p-3 text-sm"
                : "flex items-start gap-2 rounded-md border border-danger/50 bg-danger/5 p-3 text-sm"
            }
          >
            {sim.ok ? <CheckCircle2 className="text-up mt-0.5 size-4 shrink-0" /> : <AlertTriangle className="text-danger mt-0.5 size-4 shrink-0" />}
            <div>
              <div className="font-medium">{sim.ok ? "Simulation passed" : `Simulation failed: ${sim.error}`}</div>
              {!sim.ok && <div className="text-muted-foreground mt-0.5">{sim.message}</div>}
              {sim.ok && sim.unitsConsumed !== null && <div className="text-muted-foreground">{sim.unitsConsumed.toString()} compute units</div>}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!sim?.ok || sending} onClick={confirm}>
            {sending && <Loader2 className="animate-spin" />}
            {data.kind === "mock" ? "Apply (simulated)" : "Sign & send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
