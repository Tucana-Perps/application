import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-sm border px-1.5 py-px text-[10px] font-semibold tracking-[0.12em] uppercase whitespace-nowrap [&_svg]:size-3",
  {
    variants: {
      variant: {
        default: "border-border-strong text-muted-foreground",
        live: "border-live/50 text-live bg-live-dim",
        mine: "border-mine/50 text-mine bg-mine-dim",
        locked: "border-locked/50 text-locked bg-locked-dim",
        danger: "border-danger/50 text-danger",
        up: "border-up/50 text-up",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({ className, variant, ...props }: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge };
