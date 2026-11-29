"use client";

import { Turnstile } from "@marsidev/react-turnstile";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FAUCET_AMOUNT } from "@/lib/constants";
import { publicEnv } from "@/lib/env";
import { formatUsdc } from "@/lib/format";
import { useApp } from "@/lib/hooks";
import { explorerTxUrl } from "@/lib/solana-client";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

/** Chain mode faucet: Turnstile challenge, then POST /api/faucet. (Mock mode credits locally.) */
export function FaucetDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { data, account } = useApp();
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsChallenge = Boolean(publicEnv.turnstileSiteKey);

  async function submit() {
    if (!account.address) return;
    setBusy(true);
    try {
      const r = await data.requestFaucet(account.address, token);
      toast.success(`+${formatUsdc(r.amount)} demo USDC`, {
        description: r.signature ? "Minted on devnet." : undefined,
        action: r.signature ? { label: "Explorer", onClick: () => window.open(explorerTxUrl(r.signature!), "_blank", "noopener") } : undefined,
      });
      onOpenChange(false);
    } catch (e) {
      toast.error("Faucet request failed", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      setToken(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Demo USDC faucet</DialogTitle>
          <DialogDescription>
            Mints {formatUsdc(FAUCET_AMOUNT)} demo USDC on devnet to your wallet. Limited to one request per wallet per hour.
            You also need a little devnet SOL for fees:{" "}
            <a className="text-live underline-offset-4 hover:underline" href="https://faucet.solana.com" target="_blank" rel="noopener noreferrer">
              faucet.solana.com
            </a>
            .
          </DialogDescription>
        </DialogHeader>
        {needsChallenge ? (
          <Turnstile
            siteKey={publicEnv.turnstileSiteKey!}
            options={{ theme: "dark", size: "flexible" }}
            onSuccess={setToken}
            onExpire={() => setToken(null)}
            onError={() => setToken(null)}
          />
        ) : (
          <p className="text-faint text-xs">Bot check not configured (development).</p>
        )}
        <DialogFooter>
          <Button disabled={busy || (needsChallenge && !token)} onClick={submit}>
            {busy && <Loader2 className="animate-spin" />} Request {formatUsdc(FAUCET_AMOUNT, { decimals: 0 })} USDC
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
