// The reducer: apply(state, action, now) → { state, events }, or throws RuleError.
// Pure: the input state is never modified. All effects go to a draft that is returned only when
// every check and every u64 bound passed, so a rejected action changes nothing.
import { applyBid, applyLock } from "./auction.js";
import { EngineError, fail } from "./errors.js";
import { addU64, u64 } from "./math.js";
import { copyParams, validateParams } from "./params.js";
import { applyCheckpoint, applyClaimRent, applySweep } from "./rent.js";
import { draftOf, emptyPeriod, emptyPlayer, payOut, periodKey, requireConfig, walletOf } from "./state.js";
import { inOpenWindow } from "./time.js";
import type { Action, ApplyResult, EngineEvent, State } from "./types.js";

export { createState } from "./state.js";

/**
 * Input bounds. On-chain every argument is a u64 (or narrower), so a value outside u64 cannot be
 * sent at all; the engine rejects it with MathOverflow before any rule check.
 */
function checkInputs(action: Action, now: bigint): void {
  u64(now);
  switch (action.type) {
    case "Initialize":
      u64(action.athBandSeed);
      return;
    case "Fund":
    case "WithdrawTreasury":
      u64(action.amount);
      return;
    case "OpenPeriod":
    case "Sweep":
      u64(action.p);
      return;
    case "Bid":
      u64(action.p);
      u64(action.i);
      u64(action.amount);
      return;
    case "Lock":
      u64(action.p);
      u64(action.i);
      u64(action.maxCost);
      return;
    case "ClaimRent":
      u64(action.p);
      u64(action.i);
      return;
    case "Checkpoint":
      // price ≤ 0 is the adapter's OracleBadAnswer, checked inside applyCheckpoint
      u64(action.obs.time);
      return;
    case "Register":
    case "WithdrawRefund":
    case "SetPaused":
      return;
  }
}

function applyTo(d: State, action: Action, now: bigint): EngineEvent[] {
  switch (action.type) {
    case "Initialize": {
      if (d.config) fail("AlreadyInitialized");
      validateParams(action.params);
      d.config = {
        admin: action.admin,
        params: copyParams(action.params),
        rulebookVersion: action.rulebookVersion,
        athBand: action.athBandSeed,
        lastObs: null,
        ledger: { treasury: 0n, eventPool: 0n },
        paused: false,
      };
      return [];
    }
    case "Fund": {
      d.wallets.set(action.user, addU64(walletOf(d, action.user), action.amount));
      return [];
    }
    case "Register": {
      requireConfig(d);
      if (d.players.has(action.user)) fail("AlreadyRegistered");
      d.players.set(action.user, emptyPlayer());
      return [];
    }
    case "OpenPeriod": {
      const cfg = requireConfig(d);
      const pk = periodKey(action.p);
      if (d.periods.has(pk)) fail("PeriodAlreadyOpen");
      if (!inOpenWindow(cfg.params, action.p, now)) fail("OutsideOpenWindow");
      d.periods.set(pk, emptyPeriod(action.p));
      return [];
    }
    case "Bid":
      return applyBid(d, action, now);
    case "Lock":
      return applyLock(d, action, now);
    case "Checkpoint":
      return applyCheckpoint(d, action.obs, now);
    case "ClaimRent":
      return applyClaimRent(d, action, now);
    case "WithdrawRefund": {
      requireConfig(d);
      const pl = d.players.get(action.user);
      if (!pl) fail("NotRegistered");
      if (pl.refundAmount === 0n) fail("NothingToRefund");
      payOut(d, action.user, pl.refundAmount);
      d.players.set(action.user, { ...pl, refundAmount: 0n });
      return [{ type: "RefundWithdrawn", user: action.user, amount: pl.refundAmount }];
    }
    case "Sweep":
      return applySweep(d, action, now);
    case "WithdrawTreasury": {
      const cfg = requireConfig(d);
      if (action.user !== cfg.admin) fail("Unauthorized");
      if (action.amount > cfg.ledger.treasury) fail("InsufficientTreasury");
      cfg.ledger.treasury -= action.amount;
      payOut(d, cfg.admin, action.amount);
      return [{ type: "TreasuryWithdrawn", amount: action.amount }];
    }
    case "SetPaused": {
      const cfg = requireConfig(d);
      if (action.user !== cfg.admin) fail("Unauthorized");
      cfg.paused = action.paused;
      return [{ type: "PausedSet", paused: action.paused }];
    }
    default: {
      const never: never = action;
      throw new EngineError("BadInput", `unknown action ${JSON.stringify((never as { type?: unknown }).type)}`);
    }
  }
}

/**
 * Applies one action at chain time `now`. Returns the new state and the events emitted.
 * Throws RuleError (with the errors.json name and code) when a rule rejects the action, and
 * EngineError for engine misuse such as acting before Initialize. Never mutates `state`.
 */
export function apply(state: State, action: Action, now: bigint): ApplyResult {
  checkInputs(action, now);
  const d = draftOf(state);
  const events = applyTo(d, action, now);
  return { state: d, events };
}
