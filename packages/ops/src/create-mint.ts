// Demo USDC mint: a 6-decimal SPL Token mint whose mint authority is the faucet key.
//
//   FAUCET_MINT_AUTHORITY_KEYPAIR=~/keys/priceland-devnet/faucet-mint-authority.json \
//     scripts/deploy/create-mint.sh          # dry run: print the plan and simulate
//   ... scripts/deploy/create-mint.sh --yes  # create it
//
// No freeze authority. The mint authority (and fee payer, unless --payer is given) is the faucet
// key, which afterwards lives only in Vercel's server-side env (security doc 4.1).
import { generateKeyPairSigner, none, type KeyPairSigner } from "@solana/kit";
import { getCreateAccountInstruction } from "@solana-program/system";
import { getInitializeMint2Instruction, getMintSize, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { COMMON_HELP, COMMON_OPTIONS, kv, main, parse, section, sendMode } from "./cli.js";
import { loadParams } from "./rulebook.js";
import { connect, describeConnection, formatSol, getBalance, loadKeypairFile, simulateAndMaybeSend } from "./solana.js";

const HELP = `Usage: scripts/deploy/create-mint.sh [--mint-authority <keypair>] [--payer <keypair>] [--mint-keypair <keypair>] [--yes]

Creates the demo USDC mint (decimals from rulebook/params usdc.decimals) with the faucet's mint
authority. Without --yes it only prints the plan and simulates.
  --mint-authority <path>  faucet mint authority keypair (env FAUCET_MINT_AUTHORITY_KEYPAIR)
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
  const authority = await loadKeypairFile(
    values["mint-authority"] ?? process.env.FAUCET_MINT_AUTHORITY_KEYPAIR,
    "faucet mint authority",
    "FAUCET_MINT_AUTHORITY_KEYPAIR",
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

  section("Plan: create demo USDC mint");
  kv([
    ["cluster", describeConnection(conn)],
    ["mint address", mintPath ? mint.address : `${mint.address} (fresh; a new one is generated on every run)`],
    ["decimals", decimals],
    ["mint authority", `${authority.address} (faucet key)`],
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
  const result = await simulateAndMaybeSend(conn, { label: "create demo USDC mint", feePayer: payer, instructions, send });
  if (!result.sent) {
    console.log("\ndry run: nothing sent. Re-run with --yes to create the mint.");
    return;
  }

  section("Done: set these");
  console.log("Vercel (web app, Production and Preview):");
  console.log(`  DEMO_USDC_MINT=${mint.address}`);
  console.log(`  NEXT_PUBLIC_DEMO_USDC_MINT=${mint.address}`);
  console.log("  FAUCET_MINT_AUTHORITY=<contents of the faucet mint authority keypair file; set it yourself, see docs/DEPLOY.md>");
  console.log("Deploy env (for scripts/deploy/initialize.sh):");
  console.log(`  export DEMO_USDC_MINT=${mint.address}`);
});
