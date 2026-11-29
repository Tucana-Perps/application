// Tiny CLI helpers: flag parsing (node:util parseArgs) and a main() wrapper that prints errors
// without stack traces and sets the exit code.
import { parseArgs, type ParseArgsConfig } from "node:util";

type Options = NonNullable<ParseArgsConfig["options"]>;

/** Flags every on-chain tool accepts. */
export const COMMON_OPTIONS = {
  url: { type: "string", short: "u" },
  "ws-url": { type: "string" },
  cluster: { type: "string" },
  "program-id": { type: "string" },
  yes: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const satisfies Options;

export const COMMON_HELP = `Common flags:
  --url, -u <rpc>       RPC URL (env SOLANA_RPC_URL; default: public devnet, or the local
                        validator with --cluster localnet)
  --ws-url <ws>         websocket URL (env SOLANA_WS_URL; default: derived from --url)
  --cluster <name>      devnet (default), testnet or localnet. The RPC's genesis hash must match;
                        mainnet is always refused.
  --program-id <addr>   program id (env PRICELAND_PROGRAM_ID; default: the generated client's)
  --yes                 send after a successful simulation (without it: simulate only)
  --dry-run             never send, even with --yes
  --help, -h            this help`;

export function parse<const O extends Options>(options: O, argv = process.argv.slice(2)) {
  return parseArgs({ args: argv, options, strict: true, allowPositionals: false });
}

export function main(run: () => Promise<void>): void {
  run().then(
    () => {
      process.exitCode = process.exitCode ?? 0;
    },
    (e: unknown) => {
      console.error(`\nerror: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    },
  );
}

/** Whether to send: --yes and not --dry-run. Prints which mode is in effect. */
export function sendMode(values: { yes?: boolean | undefined; "dry-run"?: boolean | undefined }): boolean {
  const send = values.yes === true && values["dry-run"] !== true;
  console.log(send ? "mode: SEND (--yes): transactions are sent after a successful simulation" : "mode: dry run: simulate only, nothing is sent (re-run with --yes to send)");
  return send;
}

export function section(title: string): void {
  console.log(`\n== ${title} ==`);
}

export function kv(rows: ReadonlyArray<readonly [string, string | number | bigint]>): void {
  const w = Math.max(...rows.map(([k]) => k.length));
  for (const [k, v] of rows) console.log(`  ${k.padEnd(w)}  ${v}`);
}
