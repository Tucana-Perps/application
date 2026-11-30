import { Droplets, ExternalLink } from "lucide-react";
import { SOL_FAUCET_URL, USDC_FAUCET_URL } from "@/lib/constants";
import { cn } from "@/lib/utils";

const linkClass =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border-strong bg-panel px-2.5 text-xs font-medium transition-colors hover:border-live/60 hover:bg-accent";

/** Devnet funds come from the public faucets: Circle for USDC (select Solana Devnet), Solana for SOL. */
export function FaucetLinks({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <div data-tour="faucets" className={cn("flex items-center gap-1.5", className)}>
      <a
        href={USDC_FAUCET_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={linkClass}
        title="Circle faucet: select Solana Devnet, paste your address"
      >
        <Droplets className="text-mine size-3.5" />
        <span className={compact ? "hidden sm:inline" : undefined}>Get devnet USDC</span>
        <ExternalLink className="text-faint size-3" />
      </a>
      <a href={SOL_FAUCET_URL} target="_blank" rel="noopener noreferrer" className={linkClass} title="Solana devnet faucet (for fees)">
        <span className={compact ? "hidden sm:inline" : undefined}>Get devnet SOL</span>
        <span className={compact ? "sm:hidden" : "hidden"}>SOL</span>
        <ExternalLink className="text-faint size-3" />
      </a>
    </div>
  );
}
