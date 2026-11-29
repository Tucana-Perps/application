// Builds the instructions for a player's action with the generated PriceLand client.
//
// Pure apart from PDA derivation: everything it needs about chain state (is the player registered,
// who is the slot's current top bidder, the pinned mint and escrow) is passed in, so the account
// lists can be unit-tested without an RPC and checked against the real program in LiteSVM.

import {
  findPlayerPda,
  getOwnerClaimRentInstructionAsync,
  getUserBidInstructionAsync,
  getUserLockInstructionAsync,
  getUserRegisterInstructionAsync,
  getUserWithdrawRefundInstructionAsync,
} from "@priceland/client-solana";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import type { Address, Instruction, TransactionSigner } from "@solana/kit";
import { findEventAuthorityPda } from "./chain-codec";
import type { UserAction } from "./types";

export const INSTRUCTION_NAMES = {
  CreateTokenAccount: "create_associated_token_account_idempotent",
  Register: "user_register",
  Bid: "user_bid",
  Lock: "user_lock",
  ClaimRent: "owner_claim_rent",
  WithdrawRefund: "user_withdraw_refund",
} as const satisfies Record<UserAction["type"] | "Register" | "CreateTokenAccount", string>;

export interface BuildContext {
  programAddress: Address;
  /** The player: the connected wallet's signer (or a no-op signer in tests). */
  signer: TransactionSigner;
  /** Config.usdc_mint and Config.escrow, read from the Config account. */
  usdcMint: Address;
  escrow: Address;
  /** Whether the player's Player PDA exists. If not, user_register is prepended. */
  registered: boolean;
  /** For Bid and Lock: the slot's current top bidder, or null when the slot has no account yet. */
  topBidder: Address | null;
  /**
   * Whether the player's USDC associated token account exists. When it does not, an idempotent
   * create (payer = the player) is prepended, so a first bid, claim or refund never fails on it.
   * Defaults to true.
   */
  tokenAccountExists?: boolean;
}

export interface BuiltAction {
  names: string[];
  instructions: Instruction[];
}

/** u32 period and u16 band, as the program's instruction arguments. */
function u32(x: bigint, what: string): number {
  if (x < 0n || x > 0xffff_ffffn) throw new RangeError(`${what} ${x} does not fit u32`);
  return Number(x);
}
function u16(x: bigint, what: string): number {
  if (x < 0n || x > 0xffffn) throw new RangeError(`${what} ${x} does not fit u16`);
  return Number(x);
}

/** Actions that require a Player account (user_register is prepended for new players). */
export const needsRegistration = (action: UserAction): boolean => action.type === "Bid" || action.type === "Lock";

export async function userTokenAccount(owner: Address, mint: Address): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  return ata;
}

/**
 * The previous top bidder's Player PDA, which the program credits with the refund. Omitted (the
 * optional account is then the program id) for a first bid and when the player raises their own bid.
 */
async function prevPlayerFor(ctx: BuildContext): Promise<Address | undefined> {
  if (ctx.topBidder === null || ctx.topBidder === ctx.signer.address) return undefined;
  const [pda] = await findPlayerPda({ bidder: ctx.topBidder }, { programAddress: ctx.programAddress });
  return pda;
}

export async function buildActionInstructions(ctx: BuildContext, action: UserAction): Promise<BuiltAction> {
  const programAddress = ctx.programAddress;
  const cfg = { programAddress };
  const signer = ctx.signer;
  const [eventAuthority, token] = await Promise.all([
    findEventAuthorityPda(programAddress),
    userTokenAccount(signer.address, ctx.usdcMint),
  ]);
  const common = { escrow: ctx.escrow, usdcMint: ctx.usdcMint, eventAuthority, program: programAddress };

  const names: string[] = [];
  const instructions: Instruction[] = [];
  if (ctx.tokenAccountExists === false) {
    names.push(INSTRUCTION_NAMES.CreateTokenAccount);
    instructions.push(
      await getCreateAssociatedTokenIdempotentInstructionAsync({
        payer: signer,
        ata: token,
        owner: signer.address,
        mint: ctx.usdcMint,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      }),
    );
  }
  // Bids and locks need the player's Player PDA (it receives refunds), so a new player registers in
  // the same transaction. Claims and refunds are only possible for a registered player anyway.
  if (!ctx.registered && needsRegistration(action)) {
    names.push(INSTRUCTION_NAMES.Register);
    instructions.push(await getUserRegisterInstructionAsync({ user: signer }, cfg));
  }

  switch (action.type) {
    case "Bid": {
      const prevPlayer = await prevPlayerFor(ctx);
      instructions.push(
        await getUserBidInstructionAsync(
          {
            ...common,
            bidder: signer,
            prevPlayer,
            bidderToken: token,
            p: u32(action.p, "period"),
            i: u16(action.i, "band"),
            amount: action.amount,
          },
          cfg,
        ),
      );
      break;
    }
    case "Lock": {
      const prevPlayer = await prevPlayerFor(ctx);
      instructions.push(
        await getUserLockInstructionAsync(
          {
            ...common,
            locker: signer,
            prevPlayer,
            lockerToken: token,
            p: u32(action.p, "period"),
            i: u16(action.i, "band"),
            maxCost: action.maxCost,
          },
          cfg,
        ),
      );
      break;
    }
    case "ClaimRent":
      instructions.push(
        await getOwnerClaimRentInstructionAsync(
          { ...common, owner: signer, ownerToken: token, p: u32(action.p, "period"), i: u16(action.i, "band") },
          cfg,
        ),
      );
      break;
    case "WithdrawRefund":
      instructions.push(await getUserWithdrawRefundInstructionAsync({ ...common, user: signer, userToken: token }, cfg));
      break;
  }
  names.push(INSTRUCTION_NAMES[action.type]);
  return { names, instructions };
}
