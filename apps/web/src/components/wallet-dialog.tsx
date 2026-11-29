"use client";

import { useConnect, useIsWalletReady, useWallets } from "@solana/kit-plugin-wallet/react";
import { FlaskConical, Loader2, Wallet } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";
import { useApp } from "@/lib/hooks";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

const SUGGESTED = [
  { name: "Phantom", url: "https://phantom.com/download" },
  { name: "Solflare", url: "https://solflare.com/download" },
  { name: "Backpack", url: "https://backpack.app/download" },
];

/** The one "Connect wallet" dialog: every Wallet Standard wallet the browser exposes. */
export function WalletDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { client, data, selectDemoAccount, account } = useApp();
  const wallets = useWallets(client);
  const ready = useIsWalletReady(client);
  const { dispatch: connect, isRunning, error } = useConnect(client);

  useEffect(() => {
    if (error) toast.error("Wallet connection failed", { description: error instanceof Error ? error.message : String(error) });
  }, [error]);

  useEffect(() => {
    if (account.source === "wallet" && open) onOpenChange(false);
  }, [account.source, open, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Connect a wallet</DialogTitle>
          <DialogDescription>
            PriceLand runs on Solana <span className="text-live font-medium">devnet</span>. Switch your wallet to devnet;
            demo USDC has no value.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          {!ready && (
            <div className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" /> Looking for wallets…
            </div>
          )}
          {ready && wallets.length === 0 && (
            <div className="rounded-md border border-dashed border-border-strong p-3 text-sm">
              <p className="text-muted-foreground mb-2">No Wallet Standard wallet found in this browser. Install one:</p>
              <div className="flex flex-wrap gap-2">
                {SUGGESTED.map((w) => (
                  <a
                    key={w.name}
                    href={w.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-live text-sm underline-offset-4 hover:underline"
                  >
                    {w.name}
                  </a>
                ))}
              </div>
            </div>
          )}
          {wallets.map((w) => (
            <button
              key={w.name}
              type="button"
              disabled={isRunning}
              onClick={() => connect(w)}
              className="hover:border-live/60 hover:bg-accent flex items-center gap-3 rounded-md border border-border bg-background/40 px-3 py-2.5 text-left transition-colors disabled:opacity-50"
            >
              {w.icon ? (
                // Wallet icons are data: URIs supplied by the extension.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={w.icon} alt="" width={28} height={28} className="size-7 rounded" />
              ) : (
                <Wallet className="size-7" />
              )}
              <span className="font-medium">{w.name}</span>
              {isRunning && <Loader2 className="ml-auto size-4 animate-spin" />}
            </button>
          ))}
        </div>

        {data.kind === "mock" && (
          <div className="border-t border-border pt-3">
            <Button variant="outline" className="w-full" onClick={selectDemoAccount}>
              <FlaskConical /> Use a demo account (mock mode)
            </Button>
            <p className="text-faint mt-2 text-xs">
              Plays the mock game without a wallet. No keys exist for it and nothing is ever sent.
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
