// RPC, keypair loading, program inspection, and the simulate-then-confirm transaction flow
// shared by the deploy tools.
//
// Keypairs: only ever read from a file path the owner gives. The bytes are never printed, logged
// or included in an error message, and a keypair file inside the repository is refused.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import {
  address,
  appendTransactionMessageInstructions,
  assertIsSendableTransaction,
  assertIsTransactionWithBlockhashLifetime,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  isAddress,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type Rpc,
  type RpcSubscriptions,
  type SolanaRpcApi,
  type SolanaRpcSubscriptionsApi,
} from "@solana/kit";
import { PRICELAND_PROGRAM_ADDRESS } from "@priceland/client-solana";
import {
  assertCluster,
  clusterFromGenesisHash,
  DEFAULT_RPC,
  deriveWsUrl,
  explorerTxUrl,
  parseClusterFlag,
  safeHost,
  type Cluster,
} from "./cluster.js";
import { REPO_ROOT } from "./rulebook.js";

export const BPF_UPGRADEABLE_LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
export const LAMPORTS_PER_SOL = 1_000_000_000n;

export interface Connection {
  rpc: Rpc<SolanaRpcApi>;
  rpcSubscriptions: RpcSubscriptions<SolanaRpcSubscriptionsApi>;
  rpcUrl: string;
  cluster: Cluster;
  genesisHash: string;
}

export interface CommonFlags {
  url?: string | undefined;
  wsUrl?: string | undefined;
  cluster?: string | undefined;
}

/** Connects and checks the cluster by genesis hash (devnet unless --cluster says otherwise). */
export async function connect(flags: CommonFlags, env: NodeJS.ProcessEnv = process.env): Promise<Connection> {
  const explicit = parseClusterFlag(flags.cluster);
  const rpcUrl = flags.url ?? env.SOLANA_RPC_URL ?? DEFAULT_RPC[explicit ?? "devnet"];
  const wsUrl = flags.wsUrl ?? env.SOLANA_WS_URL ?? deriveWsUrl(rpcUrl);
  const rpc = createSolanaRpc(rpcUrl);
  let genesisHash: string;
  try {
    genesisHash = await rpc.getGenesisHash().send();
  } catch (e) {
    throw new Error(`cannot reach the RPC at ${safeHost(rpcUrl)}: ${(e as Error).message}`);
  }
  const cluster = clusterFromGenesisHash(genesisHash);
  assertCluster(cluster, explicit);
  return { rpc, rpcSubscriptions: createSolanaRpcSubscriptions(wsUrl), rpcUrl, cluster, genesisHash };
}

export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? resolve(homedir(), p.slice(2)) : resolve(p);
}

/** True when `p` is inside the repository working tree (keys must never live there). */
export function isInsideRepo(p: string, repoRoot = REPO_ROOT): boolean {
  let real: string;
  let root: string;
  try {
    real = realpathSync(p);
    root = realpathSync(repoRoot);
  } catch {
    real = resolve(p);
    root = resolve(repoRoot);
  }
  const rel = relative(root, real);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Loads a solana-keygen JSON keypair file (a 64-byte array). `label` names it in messages; the
 * file's contents never appear in any output.
 */
export async function loadKeypairFile(pathRaw: string | undefined, label: string, envName: string): Promise<KeyPairSigner> {
  if (!pathRaw) throw new Error(`${label}: set ${envName} to the keypair file path (or pass the flag)`);
  const path = expandHome(pathRaw);
  if (isInsideRepo(path)) {
    throw new Error(`${label}: ${path} is inside the repository. Keep keypairs outside the repo (security doc 4.2).`);
  }
  let text: string;
  try {
    const st = statSync(path);
    if ((st.mode & 0o077) !== 0) {
      console.warn(`warning: ${label} file ${path} is readable by group/others; run: chmod 600 ${path}`);
    }
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`${label}: cannot read ${path}`);
  }
  let bytes: unknown;
  try {
    bytes = JSON.parse(text);
  } catch {
    throw new Error(`${label}: ${path} is not a solana-keygen JSON keypair (contents not shown)`);
  }
  if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error(`${label}: ${path} is not a 64-byte keypair array (contents not shown)`);
  }
  try {
    return await createKeyPairSignerFromBytes(new Uint8Array(bytes as number[]));
  } catch {
    throw new Error(`${label}: ${path} does not hold a valid ed25519 keypair (contents not shown)`);
  }
}

export function resolveProgramId(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): Address {
  const v = flag ?? env.PRICELAND_PROGRAM_ID ?? PRICELAND_PROGRAM_ADDRESS;
  if (!isAddress(v)) throw new Error(`program id is not a valid address: ${JSON.stringify(v)}`);
  if (v !== PRICELAND_PROGRAM_ADDRESS) {
    console.warn(
      `warning: program id ${v} differs from the generated client's PRICELAND_PROGRAM_ADDRESS (${PRICELAND_PROGRAM_ADDRESS}).\n` +
        "         After `anchor keys sync` + `anchor build`, regenerate the client (pnpm --filter @priceland/client-solana gen) and commit it.",
    );
  }
  return v;
}

export interface ProgramInfo {
  programData: Address;
  upgradeAuthority: Address | null;
  deploySlot: bigint;
}

function base64Bytes(data: unknown): Uint8Array {
  if (!Array.isArray(data) || typeof data[0] !== "string") throw new Error("expected base64 account data");
  return new Uint8Array(Buffer.from(data[0], "base64"));
}

/** Parses the upgradeable loader's Program and ProgramData accounts. Throws if not deployed. */
export async function getProgramInfo(rpc: Rpc<SolanaRpcApi>, programId: Address): Promise<ProgramInfo> {
  const { value: prog } = await rpc.getAccountInfo(programId, { encoding: "base64" }).send();
  if (!prog) throw new Error(`program ${programId} is not deployed on this cluster`);
  if (prog.owner !== BPF_UPGRADEABLE_LOADER || !prog.executable) {
    throw new Error(`program ${programId} is not an upgradeable BPF program (owner ${prog.owner})`);
  }
  const pb = base64Bytes(prog.data);
  const view = new DataView(pb.buffer, pb.byteOffset, pb.byteLength);
  if (pb.length < 36 || view.getUint32(0, true) !== 2) throw new Error("unexpected program account layout");
  const programData = getAddressDecoder().decode(pb.subarray(4, 36));
  const [expected] = await getProgramDerivedAddress({
    programAddress: BPF_UPGRADEABLE_LOADER,
    seeds: [getAddressEncoder().encode(programId)],
  });
  if (expected !== programData) throw new Error("program data address mismatch");
  const { value: pd } = await rpc.getAccountInfo(programData, { encoding: "base64", dataSlice: { offset: 0, length: 45 } }).send();
  if (!pd) throw new Error("program data account missing");
  const d = base64Bytes(pd.data);
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (d.length < 13 || dv.getUint32(0, true) !== 3) throw new Error("unexpected program data layout");
  const deploySlot = dv.getBigUint64(4, true);
  const upgradeAuthority = d[12] === 1 && d.length >= 45 ? getAddressDecoder().decode(d.subarray(13, 45)) : null;
  return { programData, upgradeAuthority, deploySlot };
}

export async function getBalance(rpc: Rpc<SolanaRpcApi>, who: Address): Promise<bigint> {
  const { value } = await rpc.getBalance(who).send();
  return value;
}

export function formatSol(lamports: bigint): string {
  const whole = lamports / LAMPORTS_PER_SOL;
  const frac = (lamports % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""} SOL`;
}

export interface TxResult {
  sent: boolean;
  signature: string;
  unitsConsumed: bigint | null;
  logs: readonly string[];
}

/**
 * Builds, signs and simulates a transaction (signatures verified), printing the logs. Sends and
 * waits for confirmation only when `send` is true. Throws when the simulation fails.
 */
export async function simulateAndMaybeSend(
  conn: Connection,
  opts: { label: string; feePayer: KeyPairSigner; instructions: readonly Instruction[]; send: boolean; quiet?: boolean },
): Promise<TxResult> {
  const { value: blockhash } = await conn.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(opts.feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(opts.instructions, m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  const signature = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  const { value: sim } = await conn.rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" })
    .send();
  const logs = sim.logs ?? [];
  if (!opts.quiet || sim.err) {
    console.log(`\n[simulate] ${opts.label}: ${sim.err ? "FAILED" : "ok"}${sim.unitsConsumed !== undefined ? `, ${sim.unitsConsumed} compute units` : ""}`);
    for (const line of logs) console.log(`  | ${line}`);
  }
  if (sim.err) {
    throw new Error(`simulation of "${opts.label}" failed: ${JSON.stringify(sim.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  }
  if (!opts.send) return { sent: false, signature, unitsConsumed: sim.unitsConsumed ?? null, logs };

  assertIsSendableTransaction(signed);
  assertIsTransactionWithBlockhashLifetime(signed);
  const sendAndConfirm = sendAndConfirmTransactionFactory({
    rpc: conn.rpc as Parameters<typeof sendAndConfirmTransactionFactory>[0]["rpc"],
    rpcSubscriptions: conn.rpcSubscriptions as Parameters<typeof sendAndConfirmTransactionFactory>[0]["rpcSubscriptions"],
  });
  await sendAndConfirm(signed, { commitment: "confirmed" });
  console.log(`[sent] ${opts.label}: ${signature}\n       ${explorerTxUrl(signature, conn.cluster, conn.rpcUrl)}`);
  return { sent: true, signature, unitsConsumed: sim.unitsConsumed ?? null, logs };
}

export function describeConnection(conn: Connection): string {
  return `${conn.cluster} (rpc host ${safeHost(conn.rpcUrl)}, genesis ${conn.genesisHash})`;
}
