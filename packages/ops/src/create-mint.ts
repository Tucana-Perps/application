// Local-testing only: a 6-decimal SPL Token mint standing in for USDC on a localnet, where Circle's
// devnet USDC does not exist (scripts/deploy/local-e2e.sh). NOT part of the devnet deploy: devnet
// uses Circle's devnet USDC (4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU), see initialize.ts.
//
//   TEST_MINT_AUTHORITY_KEYPAIR=<throwaway keypair> scripts/deploy/create-mint.sh --cluster localnet [--yes]
//
// No freeze authority.
import { generateKeyPairSigner, none, type KeyPairSigner } from "@solana/kit";
import { getCreateAccountInstruction } from "@solana-program/system";
import { getInitializeMint2Instruction, getMintSize, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { COMMON_HELP, COMMON_OPTIONS, kv, main, parse, section, sendMode } from "./cli.js";
import { loadParams } from "./rulebook.js";
import { connect, describeConnection, formatSol, getBalance, loadKeypairFile, simulateAndMaybeSend } from "./solana.js";

const HELP = `Usage: scripts/deploy/create-mint.sh [--mint-authority <keypair>] [--payer <keypair>] [--mint-keypair <keypair>] [--yes]

Local testing only (the devnet deploy uses Circle's devnet USDC). Creates a stand-in USDC mint
(decimals from rulebook/params usdc.decimals). Without --yes it only prints the plan and simulates.
  --mint-authority <path>  test mint authority keypair (env TEST_MINT_AUTHORITY_KEYPAIR)
  --payer <path>           fee payer (env DEPLOY_PAYER_KEYPAIR; default: the mint authority)
  --mint-keypair <path>    use this keypair as the mint address (default: a fresh one, used once
                           and discarded: the mint account needs no key after creation)

${COMMON_HELP}`;

main(async () => {
  const { values } = parse({
    ...COMMON_OPTIONS,
    "mint-authority": { type: "string" },
    payer: { type: "string" },
    "mint-keypair": { type: "string" },
  });
  if (values.help) return void console.log(HELP);
  const send = sendMode(values);
  const { raw } = loadParams();
  const decimals = (raw.usdc as { decimals?: number } | undefined)?.decimals;
  if (decimals !== 6) throw new Error(`rulebook/params usdc.decimals must be 6 (got ${decimals})`);

  const conn = await connect({ url: values.url, wsUrl: values["ws-url"], cluster: values.cluster });
  if (conn.cluster === "devnet") {
    throw new Error("create-mint is for local testing only: on devnet, initialize uses Circle's devnet USDC (no mint to create)");
  }
  const authority = await loadKeypairFile(
    values["mint-authority"] ?? process.env.TEST_MINT_AUTHORITY_KEYPAIR,
    "test mint authority",
    "TEST_MINT_AUTHORITY_KEYPAIR",
  );
  const payerPath = values.payer ?? process.env.DEPLOY_PAYER_KEYPAIR;
  const payer: KeyPairSigner = payerPath ? await loadKeypairFile(payerPath, "fee payer", "DEPLOY_PAYER_KEYPAIR") : authority;
  const mintPath = values["mint-keypair"];
  const mint = mintPath ? await loadKeypairFile(mintPath, "mint keypair", "--mint-keypair") : await generateKeyPairSigner();

  if (mintPath) {
    const { value: existing } = await conn.rpc.getAccountInfo(mint.address, { encoding: "base64" }).send();
    if (existing) throw new Error(`mint account ${mint.address} already exists`);
  }

  const space = BigInt(getMintSize());
  const rent = await conn.rpc.getMinimumBalanceForRentExemption(space).send();
  const balance = await getBalance(conn.rpc, payer.address);

  section("Plan: create a local test USDC mint");
  kv([
    ["cluster", describeConnection(conn)],
    ["mint address", mintPath ? mint.address : `${mint.address} (fresh; a new one is generated on every run)`],
    ["decimals", decimals],
    ["mint authority", `${authority.address} (test key)`],
    ["freeze authority", "none"],
    ["fee payer", `${payer.address} (balance ${formatSol(balance)})`],
    ["rent", `${formatSol(rent)} for ${space} bytes`],
  ]);
  if (balance < rent + 10_000n) {
    throw new Error(`fee payer ${payer.address} has ${formatSol(balance)}; fund it first (devnet: https://faucet.solana.com)`);
  }

  const instructions = [
    getCreateAccountInstruction({ payer, newAccount: mint, lamports: rent, space, programAddress: TOKEN_PROGRAM_ADDRESS }),
    getInitializeMint2Instruction({ mint: mint.address, decimals, mintAuthority: authority.address, freezeAuthority: none() }),
  ];
  const result = await simulateAndMaybeSend(conn, { label: "create test USDC mint", feePayer: payer, instructions, send });
  if (!result.sent) {
    console.log("\ndry run: nothing sent. Re-run with --yes to create the mint.");
    return;
  }

  section("Done: for scripts/deploy/initialize.sh on this cluster");
  console.log(`  USDC_MINT=${mint.address}`);
});
