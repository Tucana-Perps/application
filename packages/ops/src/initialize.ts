// admin_initialize: creates Config and the escrow, pinning the USDC mint, the params and
// the reviewed ATH band seed forever (security doc 3.6). The signer must be the program's upgrade
// authority.
//
// On devnet the mint defaults to Circle's devnet USDC; it is verified to be a 6-decimal classic SPL
// Token mint before anything is sent.
//
//   UPGRADE_AUTHORITY_KEYPAIR=~/keys/priceland-devnet/upgrade-authority.json \
//     scripts/deploy/initialize.sh          # checks + simulation + summary, nothing sent
//   ... scripts/deploy/initialize.sh --yes  # send
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { address, isAddress, isSome, type Address } from "@solana/kit";
import { fetchMaybeMint, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  fetchMaybeConfig,
  findConfigPda,
  findEscrowPda,
  getAdminInitializeInstructionAsync,
  type Config,
} from "@priceland/client-solana";
import { formatUsd, verifyAthSeedFile } from "./ath.js";
import { configMismatches } from "./checks.js";
import { COMMON_HELP, COMMON_OPTIONS, kv, main, parse, section, sendMode } from "./cli.js";
import { ATH_SEED_FILE, loadAthSeedFile, loadParams, loadRulebookVersion, REPO_ROOT } from "./rulebook.js";
import {
  connect,
  describeConnection,
  formatSol,
  getBalance,
  getProgramInfo,
  loadKeypairFile,
  resolveProgramId,
  simulateAndMaybeSend,
} from "./solana.js";

/** Circle's devnet USDC (classic SPL Token, 6 decimals). */
export const CIRCLE_DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

const HELP = `Usage: scripts/deploy/initialize.sh [--admin <keypair>] [--mint <address>] [--seed-file <file>] [--yes]

Calls admin_initialize once. Checks the cluster (devnet unless --cluster), that the signer is the
program's upgrade authority, the mint (6 decimals, SPL Token), and the signed-off ATH seed file;
simulates and prints the summary. Sends only with --yes.
  --admin <path>      upgrade authority keypair (env UPGRADE_AUTHORITY_KEYPAIR); becomes Config.admin
  --mint <address>    USDC mint (env USDC_MINT; default on devnet: Circle's devnet USDC
                      ${CIRCLE_DEVNET_USDC_MINT}; required on other clusters)
  --seed-file <path>  reviewed ATH seed (default: rulebook/params/ath-seed.devnet.json)

${COMMON_HELP}`;

/** [programs.<cluster>] priceland = "..." from Anchor.toml, if present. */
function anchorTomlProgramId(cluster: string): string | null {
  try {
    const text = readFileSync(join(REPO_ROOT, "Anchor.toml"), "utf8");
    const block = text.split(/^\[/m).find((b) => b.startsWith(`programs.${cluster}]`));
    return block?.match(/^priceland\s*=\s*"([^"]+)"/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

function printConfig(addr: Address, cfg: Config): void {
  kv([
    ["config", addr],
    ["admin", cfg.admin],
    ["usdcMint", cfg.usdcMint],
    ["oracleFeed", cfg.oracleFeed],
    ["escrow", cfg.escrow],
    ["rulebookVersion", cfg.rulebookVersion],
    ["athBand", cfg.athBand],
    ["lastObs", isSome(cfg.lastObs) ? `time ${cfg.lastObs.value.time}, band ${cfg.lastObs.value.band}` : "none yet"],
    ["paused", String(cfg.paused)],
    ["genesis / periodLen", `${cfg.params.genesis} / ${cfg.params.periodLen}`],
  ]);
}

main(async () => {
  const { values } = parse({
    ...COMMON_OPTIONS,
    admin: { type: "string" },
    mint: { type: "string" },
    "seed-file": { type: "string" },
  });
  if (values.help) return void console.log(HELP);
  const send = sendMode(values);

  const { params, raw } = loadParams();
  const rulebookVersion = loadRulebookVersion();
  const oracleFeed = (raw.oracle as { feed?: string } | undefined)?.feed ?? "";
  const seedPath = values["seed-file"] ?? ATH_SEED_FILE;
  const seedFile = loadAthSeedFile(seedPath);
  const athBandSeed = verifyAthSeedFile(seedFile, params.bands);

  const conn = await connect({ url: values.url, wsUrl: values["ws-url"], cluster: values.cluster });
  const mintRaw = values.mint ?? process.env.USDC_MINT ?? (conn.cluster === "devnet" ? CIRCLE_DEVNET_USDC_MINT : undefined);
  if (!mintRaw || !isAddress(mintRaw)) {
    throw new Error(`set USDC_MINT (or --mint) to a 6-decimal SPL Token mint (on devnet the default is ${CIRCLE_DEVNET_USDC_MINT})`);
  }
  const mint = address(mintRaw);
  if (conn.cluster === "devnet" && mint !== CIRCLE_DEVNET_USDC_MINT) {
    console.warn(`warning: ${mint} is not Circle's devnet USDC (${CIRCLE_DEVNET_USDC_MINT}); players will not get it from faucet.circle.com`);
  }
  const programId = resolveProgramId(values["program-id"]);
  const tomlId = anchorTomlProgramId(conn.cluster);
  if (tomlId && tomlId !== programId) {
    console.warn(`warning: Anchor.toml [programs.${conn.cluster}] priceland = ${tomlId}, but the program id in use is ${programId}`);
  }
  const admin = await loadKeypairFile(values.admin ?? process.env.UPGRADE_AUTHORITY_KEYPAIR, "upgrade authority", "UPGRADE_AUTHORITY_KEYPAIR");

  const info = await getProgramInfo(conn.rpc, programId);
  const [configPda] = await findConfigPda({ programAddress: programId });
  const [escrowPda] = await findEscrowPda({ programAddress: programId });
  const want = { admin: admin.address, mint, oracleFeed, rulebookVersion, params };

  const existing = await fetchMaybeConfig(conn.rpc, configPda);
  if (existing.exists) {
    section("Already initialized");
    printConfig(configPda, existing.data);
    const diff = configMismatches(existing.data, want);
    if (diff.length) throw new Error(`Config exists and differs from this deploy:\n  ${diff.join("\n  ")}`);
    console.log("\nConfig matches this deploy (athBand may have risen since init, which is expected). Nothing to do.");
    return;
  }

  if (info.upgradeAuthority === null) throw new Error("program is immutable (no upgrade authority): admin_initialize cannot be authorized");
  if (info.upgradeAuthority !== admin.address) {
    throw new Error(`signer ${admin.address} is not the program's upgrade authority (${info.upgradeAuthority})`);
  }

  const mintAcc = await fetchMaybeMint(conn.rpc, mint);
  if (!mintAcc.exists) throw new Error(`mint ${mint} does not exist on this cluster`);
  if (mintAcc.programAddress !== TOKEN_PROGRAM_ADDRESS) throw new Error(`mint ${mint} is not an SPL Token (Tokenkeg) mint`);
  if (mintAcc.data.decimals !== 6) throw new Error(`mint ${mint} has ${mintAcc.data.decimals} decimals; need 6`);
  const mintAuthority = isSome(mintAcc.data.mintAuthority) ? mintAcc.data.mintAuthority.value : "none (fixed supply!)";
  const freeze = isSome(mintAcc.data.freezeAuthority) ? mintAcc.data.freezeAuthority.value : "none";

  const balance = await getBalance(conn.rpc, admin.address);
  section("Plan: admin_initialize (one time, permanent)");
  kv([
    ["cluster", describeConnection(conn)],
    ["program", programId],
    ["program data", `${info.programData} (deployed at slot ${info.deploySlot})`],
    ["upgrade authority", `${info.upgradeAuthority} = signer`],
    ["admin (signer)", `${admin.address} (balance ${formatSol(balance)})`],
    ["config PDA", configPda],
    ["escrow PDA", escrowPda],
    ["USDC mint", `${mint}${mint === CIRCLE_DEVNET_USDC_MINT ? " = Circle devnet USDC" : ""} (6 decimals, mint authority ${mintAuthority}, freeze ${freeze})`],
    ["oracle feed", `${oracleFeed} (compiled into the program)`],
    ["rulebook", rulebookVersion],
    ["genesis", `${params.genesis} (${new Date(Number(params.genesis) * 1000).toISOString()}), period ${params.periodLen}s`],
    ["ath_band_seed", `${athBandSeed}  (max high ${seedFile.maxHigh} USD on ${seedFile.maxHighDate}; band ${formatUsd(BigInt(seedFile.bandLower))} .. ${formatUsd(BigInt(seedFile.bandUpper))})`],
    ["seed signed off", `${seedFile.signedOff.by} at ${seedFile.signedOff.at}`],
  ]);

  const ix = await getAdminInitializeInstructionAsync(
    { admin, usdcMint: mint, program: programId, programData: info.programData, athBandSeed },
    { programAddress: programId },
  );
  const result = await simulateAndMaybeSend(conn, { label: "admin_initialize", feePayer: admin, instructions: [ix], send });
  if (!result.sent) {
    console.log("\ndry run: nothing sent. Review the plan above, then re-run with --yes to initialize (permanent).");
    return;
  }

  const after = await fetchMaybeConfig(conn.rpc, configPda, { commitment: "confirmed" });
  if (!after.exists) throw new Error("sent, but Config is not readable yet; re-run this script to verify");
  section("Initialized");
  printConfig(configPda, after.data);
  const diff = configMismatches(after.data, want);
  if (after.data.athBand !== athBandSeed) diff.push(`athBand ${after.data.athBand} != ${athBandSeed}`);
  if (diff.length) throw new Error(`Config differs from the plan:\n  ${diff.join("\n  ")}`);
  console.log("\nConfig verified. Next: scripts/deploy/open-periods.sh, then start the keeper.");
});
