// Warm-up helper: opens every period that public_open_period currently accepts (anyone may call
// it), so bidding works before the keeper is running. The keeper keeps doing this afterwards.
//
//   DEPLOY_PAYER_KEYPAIR=~/keys/priceland-devnet/keeper.json scripts/deploy/open-periods.sh        # plan + simulate
//   DEPLOY_PAYER_KEYPAIR=~/keys/priceland-devnet/keeper.json scripts/deploy/open-periods.sh --yes  # send
import { address, type Address } from "@solana/kit";
import { fetchAllMaybePeriod, fetchMaybeConfig, findConfigPda, findPeriodPda, getPeriodSize, getPublicOpenPeriodInstructionAsync } from "@priceland/client-solana";
import { chunk, openablePeriods, paramsMismatches } from "./checks.js";
import { COMMON_HELP, COMMON_OPTIONS, kv, main, parse, section, sendMode } from "./cli.js";
import { loadParams } from "./rulebook.js";
import { connect, describeConnection, formatSol, getBalance, loadKeypairFile, resolveProgramId, simulateAndMaybeSend, type Connection } from "./solana.js";

const HELP = `Usage: scripts/deploy/open-periods.sh [--payer <keypair>] [--from <p>] [--to <p>] [--batch <n>] [--yes]

Opens the periods public_open_period accepts now (the current period and up to openAheadPeriods
ahead), skipping ones already open. Simulates every transaction; sends only with --yes.
  --payer <path>   fee and rent payer (env DEPLOY_PAYER_KEYPAIR); any funded key, e.g. the keeper's
  --from <p>       lowest period index to consider (default: the current period)
  --to <p>         highest period index to consider (default: current + openAheadPeriods)
  --batch <n>      public_open_period instructions per transaction (default 6)

${COMMON_HELP}`;

const SYSVAR_CLOCK = address("SysvarC1ock11111111111111111111111111111111");

/** Clock.unix_timestamp, the time the program checks the open window against. */
async function clusterUnixTime(conn: Connection): Promise<bigint> {
  const { value } = await conn.rpc.getAccountInfo(SYSVAR_CLOCK, { encoding: "base64", commitment: "confirmed" }).send();
  if (!value) throw new Error("cannot read the Clock sysvar");
  const data = Buffer.from((value.data as unknown as [string, string])[0], "base64");
  // Clock: slot u64, epoch_start_timestamp i64, epoch u64, leader_schedule_epoch u64, unix_timestamp i64
  return data.readBigInt64LE(32);
}

function parseIndex(v: string | undefined, name: string): bigint | undefined {
  if (v === undefined) return undefined;
  if (!/^[0-9]+$/.test(v)) throw new Error(`${name} must be a non-negative integer`);
  return BigInt(v);
}

main(async () => {
  const { values } = parse({
    ...COMMON_OPTIONS,
    payer: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    batch: { type: "string", default: "6" },
  });
  if (values.help) return void console.log(HELP);
  const send = sendMode(values);
  const batch = Number(values.batch);
  if (!Number.isInteger(batch) || batch < 1 || batch > 12) throw new Error("--batch must be 1..12");
  const from = parseIndex(values.from, "--from");
  const to = parseIndex(values.to, "--to");

  const conn = await connect({ url: values.url, wsUrl: values["ws-url"], cluster: values.cluster });
  const programId = resolveProgramId(values["program-id"]);
  const payer = await loadKeypairFile(values.payer ?? process.env.DEPLOY_PAYER_KEYPAIR, "fee payer", "DEPLOY_PAYER_KEYPAIR");

  const [configPda] = await findConfigPda({ programAddress: programId });
  const config = await fetchMaybeConfig(conn.rpc, configPda);
  if (!config.exists) throw new Error(`Config ${configPda} not found: run scripts/deploy/initialize.sh first`);
  const diff = paramsMismatches(config.data.params, loadParams().params);
  if (diff.length) console.warn(`warning: on-chain params differ from rulebook/params (using on-chain):\n  ${diff.join("\n  ")}`);
  const p = config.data.params;

  const now = await clusterUnixTime(conn);
  const all = openablePeriods(p, now).filter((x) => (from === undefined || x >= from) && (to === undefined || x <= to));
  const pdas: Address[] = [];
  for (const x of all) pdas.push((await findPeriodPda({ p: Number(x) }, { programAddress: programId }))[0]);
  const existing = pdas.length ? await fetchAllMaybePeriod(conn.rpc, pdas) : [];
  const todo = all.filter((_x, i) => !existing[i]?.exists);

  const rentEach = await conn.rpc.getMinimumBalanceForRentExemption(BigInt(getPeriodSize())).send();
  const balance = await getBalance(conn.rpc, payer.address);
  section("Plan: open periods");
  kv([
    ["cluster", describeConnection(conn)],
    ["program", programId],
    ["cluster time", `${now} (${new Date(Number(now) * 1000).toISOString()})`],
    ["openable now", all.length ? `p = ${all[0]} .. ${all[all.length - 1]} (${all.length})` : "none (before the first open window)"],
    ["already open", all.length - todo.length],
    ["to open", todo.length ? todo.join(", ") : "none"],
    ["payer", `${payer.address} (balance ${formatSol(balance)})`],
    ["rent (approx.)", `${formatSol(rentEach * BigInt(todo.length))} (${formatSol(rentEach)} each, plus fees)`],
  ]);
  if (todo.length === 0) {
    console.log("\nnothing to do.");
    return;
  }

  const ixs = await Promise.all(
    todo.map((x) => getPublicOpenPeriodInstructionAsync({ payer, config: configPda, p: Number(x) }, { programAddress: programId })),
  );
  let sent = 0;
  const groups = chunk(ixs, batch);
  const labels = chunk(todo, batch);
  for (let i = 0; i < groups.length; i++) {
    const ps = labels[i] as bigint[];
    const r = await simulateAndMaybeSend(conn, {
      label: `public_open_period p=${ps.join(",")}`,
      feePayer: payer,
      instructions: groups[i] as typeof ixs,
      send,
      quiet: true,
    });
    console.log(`  ${r.sent ? "opened" : "simulated ok"}: p = ${ps.join(", ")}${r.unitsConsumed !== null ? ` (${r.unitsConsumed} CU)` : ""}`);
    if (r.sent) sent += ps.length;
  }
  console.log(send ? `\nopened ${sent} period(s).` : "\ndry run: nothing sent. Re-run with --yes to open them.");
});
