// Entry point: env config → feed watcher → keeper loop → health server.

import { address, createSolanaRpc, createSolanaRpcSubscriptions, type KeyPairSigner } from "@solana/kit";
import { ConfigError, describeConfig, loadConfig, loadKeeperSigner, placeholderProgramId } from "./config.js";
import { createKitFeedTransport, FeedWatcher } from "./feed/watcher.js";
import { HealthMonitor, newStatus, serverPort, startHealthServer } from "./health.js";
import { createChainReader, Keeper } from "./keeper.js";
import { createLogger, errorMessage } from "./log.js";
import { PdaCache } from "./pdas.js";
import { defaultParamsPath, loadDeploymentParams } from "./rules/params.js";
import { DryRunSender } from "./sender/dry-run.js";
import { pricelandInstructions, ProgramSender } from "./sender/program.js";
import type { CheckpointSender } from "./sender/types.js";

const OPEN_CHECK_MS = 15_000;
const WALLET_CHECK_MS = 60_000;
const HEALTH_CHECK_MS = 5_000;

async function main(): Promise<void> {
  const cfg = loadConfig(process.env);
  const log = createLogger({ level: cfg.logLevel });

  if (cfg.mode === "send" && !pricelandInstructions) {
    log.error(
      "MODE=send needs the Codama-generated program client, which does not exist yet; " +
        "run MODE=dry-run until src/sender/program.ts is wired to it",
    );
    process.exit(1);
  }

  const deployment = await loadDeploymentParams(cfg.paramsFile ?? defaultParamsPath());
  const { params, oracle } = deployment;
  const programId = cfg.programId ?? placeholderProgramId();

  log.info("keeper starting", {
    ...describeConfig(cfg),
    rulebook: deployment.rulebook,
    deployment: deployment.deployment,
    feed: oracle.feed,
  });
  if (cfg.rpcIsPublicDefault) {
    log.warn("RPC_URL unset: using the public devnet RPC; production keepers should use a trusted RPC (Helius)");
  }
  if (!cfg.programId) log.warn("PRICELAND_PROGRAM_ID unset: PDAs in dry-run logs use a placeholder program id", { programId });

  const rpc = createSolanaRpc(cfg.rpcUrl);
  const rpcSubscriptions = createSolanaRpcSubscriptions(cfg.wsUrl);

  let signer: KeyPairSigner | null = null;
  if (cfg.keypair) {
    signer = await loadKeeperSigner(cfg.keypair);
    log.info("keeper fee payer loaded", { payer: signer.address });
  }

  let sender: CheckpointSender;
  if (cfg.mode === "send" && signer && pricelandInstructions) {
    sender = new ProgramSender({
      rpc,
      rpcSubscriptions,
      payer: signer,
      builders: pricelandInstructions,
      log,
      priorityFeeMicroLamports: cfg.priorityFeeMicroLamports,
    });
  } else {
    sender = new DryRunSender(log, signer?.address ?? null);
  }

  const status = newStatus(sender.mode, Date.now());
  const keeper = new Keeper({
    params,
    programId,
    programIdIsPlaceholder: cfg.programId === null,
    oracle: address(oracle.feed),
    pdas: new PdaCache(programId),
    sender,
    chain: createChainReader(rpc),
    status,
    log,
    payer: signer?.address ?? null,
  });
  await keeper.refreshLastCheckpoint();

  const server = await startHealthServer({ status, port: cfg.healthPort });
  log.info("health endpoint listening", { url: `http://0.0.0.0:${serverPort(server)}/health` });

  const watcher = new FeedWatcher({
    transport: createKitFeedTransport(rpc, rpcSubscriptions, address(oracle.feed)),
    expectedOwner: oracle.program,
    expectedDecimals: oracle.decimals,
    onRound: (round) => keeper.onRound(round),
    log,
  });
  watcher.start();

  const monitor = new HealthMonitor(status, log);
  void keeper.openTick();
  void keeper.walletTick();
  const timers = [
    setInterval(() => void keeper.openTick(), OPEN_CHECK_MS),
    setInterval(() => void keeper.walletTick(), WALLET_CHECK_MS),
    setInterval(() => monitor.tick(), HEALTH_CHECK_MS),
  ];

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info("shutting down", { signal });
    timers.forEach(clearInterval);
    await watcher.stop();
    await keeper.idle();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((e: unknown) => {
  // ConfigError messages are written to be safe to print; anything else prints its message only.
  const message = e instanceof ConfigError ? e.message : errorMessage(e);
  process.stderr.write(`${new Date().toISOString()} ERROR keeper failed to start: ${message}\n`);
  process.exit(1);
});
