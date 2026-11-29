// Entry point: env config → feed watcher → keeper loop → health server.

import { PRICELAND_PROGRAM_ADDRESS } from "@priceland/client-solana";
import { address, createSolanaRpc, createSolanaRpcSubscriptions, type KeyPairSigner } from "@solana/kit";
import { createConfigReader, paramsDiff, type ConfigReader } from "./chain-config.js";
import { ConfigError, describeConfig, loadConfig, loadKeeperSigner, placeholderProgramId } from "./config.js";
import { createKitFeedTransport, FeedWatcher } from "./feed/watcher.js";
import { HealthMonitor, newStatus, serverPort, startHealthServer } from "./health.js";
import { createChainReader, Keeper } from "./keeper.js";
import { createLogger, errorMessage } from "./log.js";
import { PdaCache } from "./pdas.js";
import type { PrevCheckpoint } from "./planner.js";
import { defaultParamsPath, loadDeploymentParams } from "./rules/params.js";
import { DryRunSender } from "./sender/dry-run.js";
import { createPricelandInstructions, ProgramSender } from "./sender/program.js";
import type { CheckpointSender } from "./sender/types.js";

const OPEN_CHECK_MS = 15_000;
const WALLET_CHECK_MS = 60_000;
const HEALTH_CHECK_MS = 5_000;

async function main(): Promise<void> {
  const cfg = loadConfig(process.env);
  const log = createLogger({ level: cfg.logLevel });

  const deployment = await loadDeploymentParams(cfg.paramsFile ?? defaultParamsPath());
  const { oracle } = deployment;
  let params = deployment.params;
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
  else if (cfg.programId !== PRICELAND_PROGRAM_ADDRESS) {
    log.warn("PRICELAND_PROGRAM_ID differs from the id the program and client were built with", {
      programId: cfg.programId,
      built: PRICELAND_PROGRAM_ADDRESS,
    });
  }

  const rpc = createSolanaRpc(cfg.rpcUrl);
  const rpcSubscriptions = createSolanaRpcSubscriptions(cfg.wsUrl);

  const pdas = new PdaCache(programId);
  let configReader: ConfigReader | null = null;
  let initialCheckpoint: PrevCheckpoint | null = null;
  if (cfg.programId) {
    configReader = createConfigReader(rpc, await pdas.config());
    const config = await configReader.read().catch((e: unknown) => {
      log.warn("Config read failed at startup", { error: errorMessage(e) });
      return undefined;
    });
    if (config === null || config === undefined) {
      if (cfg.mode === "send") {
        throw new Error(`Config account ${await pdas.config()} not readable; is the program initialized on this cluster?`);
      }
      if (config === null) log.warn("Config account not found: the program is not initialized here; dry-run continues with the params file");
    } else {
      // The program checks against Config.params, so the chain wins over the params file.
      const diff = paramsDiff(params, config.params);
      if (diff.length > 0) log.warn("Config.params differ from the params file; using Config.params", { fields: diff.join(",") });
      params = config.params;
      initialCheckpoint = config.lastObs;
      if (config.oracleFeed !== oracle.feed) {
        throw new Error(`Config.oracle_feed ${config.oracleFeed} differs from the params file feed ${oracle.feed}`);
      }
      log.info("program config read", {
        rulebook: config.rulebookVersion,
        athBand: config.athBand,
        lastObsTime: config.lastObs?.time ?? "none",
        lastObsBand: config.lastObs?.band ?? "none",
        paused: config.paused,
      });
      if (config.paused) log.warn("program is paused: checkpoints will be rejected until it is unpaused");
    }
  }

  let signer: KeyPairSigner | null = null;
  if (cfg.keypair) {
    signer = await loadKeeperSigner(cfg.keypair);
    log.info("keeper fee payer loaded", { payer: signer.address });
  }

  let sender: CheckpointSender;
  if (cfg.mode === "send" && signer) {
    sender = new ProgramSender({
      rpc,
      rpcSubscriptions,
      payer: signer,
      builders: createPricelandInstructions(programId),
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
    pdas,
    sender,
    chain: createChainReader(rpc),
    status,
    log,
    payer: signer?.address ?? null,
    configReader,
    initialCheckpoint,
  });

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
