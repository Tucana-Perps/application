use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use super::auction;
use crate::constants::{CONFIG_SEED, PERIOD_SEED, PLAYER_SEED, SLOT_SEED};
use crate::errors::PricelandError;
use crate::events::BidPlaced;
use crate::math;
use crate::state::{Config, Period, Player, Slot, SLOT_SPACE};
use crate::util;

#[event_cpi]
#[derive(Accounts)]
#[instruction(p: u32, i: u16)]
pub struct UserBid<'info> {
    /// Bidder; pays the slot's rent on a first bid.
    #[account(mut)]
    pub bidder: Signer<'info>,

    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// CHECK: the bidder's Player; `NotRegistered` if missing. Address fixed by seeds.
    #[account(mut, seeds = [PLAYER_SEED, bidder.key().as_ref()], bump)]
    pub player: UncheckedAccount<'info>,

    /// CHECK: `PeriodNotOpen` if missing. Address fixed by seeds.
    #[account(mut, seeds = [PERIOD_SEED, p.to_le_bytes().as_ref()], bump)]
    pub period: UncheckedAccount<'info>,

    /// CHECK: created by the first bid on the slot. Address fixed by seeds.
    #[account(mut, seeds = [SLOT_SEED, p.to_le_bytes().as_ref(), i.to_le_bytes().as_ref()], bump)]
    pub slot: UncheckedAccount<'info>,

    /// CHECK: the previous top bidder's Player, credited with their refund. Validated in the
    /// handler against `slot.top_bidder`. Omit for a first bid or when raising your own bid.
    #[account(mut)]
    pub prev_player: Option<UncheckedAccount<'info>>,

    #[account(mut, token::mint = config.usdc_mint, token::authority = bidder)]
    pub bidder_token: Account<'info, TokenAccount>,

    #[account(mut, address = config.escrow)]
    pub escrow: Account<'info, TokenAccount>,

    #[account(address = config.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<UserBid>, p: u32, i: u16, amount: u64) -> Result<()> {
    let accs = &ctx.accounts;
    let config = &accs.config;
    let params = &config.params;
    let bidder = accs.bidder.key();
    let now = i128::from(Clock::get()?.unix_timestamp);

    // 1. Paused
    require!(!config.paused, PricelandError::Paused);
    // 2. NotRegistered
    let _player: Player =
        util::load_optional(&accs.player)?.ok_or(PricelandError::NotRegistered)?;
    // 3. InvalidBand
    require!(u64::from(i) < params.bands.band_count, PricelandError::InvalidBand);
    // 4. PeriodNotOpen
    let mut period: Period =
        util::load_optional(&accs.period)?.ok_or(PricelandError::PeriodNotOpen)?;
    require!(period.p == p, ErrorCode::ConstraintSeeds);
    // 5. AuctionClosed: now >= T(p)
    let start = math::period_start(params, p)?;
    require!(now < start, PricelandError::AuctionClosed);
    // 6. OutsideOpenWindow: now < T(p) - openAhead * periodLen
    let opens = start
        .checked_sub(math::open_ahead_secs(params)?)
        .ok_or(PricelandError::MathOverflow)?;
    require!(now >= opens, PricelandError::OutsideOpenWindow);
    // 7. SlotLocked
    let existing: Option<Slot> = util::load_optional(&accs.slot)?;
    if let Some(slot) = &existing {
        auction::check_slot_identity(slot, p, i, ctx.bumps.slot)?;
        require!(!slot.locked, PricelandError::SlotLocked);
    }
    // 8. BelowMinBid / BidTooLow
    match &existing {
        None => require!(amount >= params.min_bid, PricelandError::BelowMinBid),
        Some(slot) => {
            let raise = math::raise_bps(params, slot.bidder_count, i, &config.last_obs)?;
            let min = math::min_next_bid(slot.top_bid, raise)?;
            require!(amount >= min, PricelandError::BidTooLow);
        }
    }
    // 9. InsufficientFunds
    require!(
        accs.bidder_token.amount >= amount,
        PricelandError::InsufficientFunds
    );

    // Effects.
    util::pay_in(
        &accs.bidder_token,
        &accs.escrow,
        &accs.usdc_mint,
        &accs.bidder,
        amount,
    )?;

    let old_top = existing.as_ref().map_or(0, |s| s.top_bid);
    period.sum_top = math::sub(math::add(period.sum_top, amount)?, old_top)?;

    let (slot, refunded) = match existing {
        None => {
            let bump = ctx.bumps.slot;
            let p_bytes = p.to_le_bytes();
            let i_bytes = i.to_le_bytes();
            util::create_pda(
                &accs.bidder.to_account_info(),
                &accs.slot.to_account_info(),
                SLOT_SPACE,
                &crate::ID,
                &[SLOT_SEED, p_bytes.as_ref(), i_bytes.as_ref(), &[bump]],
            )?;
            period.bid_slot_count = math::add(period.bid_slot_count, 1)?;
            let slot = Slot {
                p,
                i,
                top_bidder: bidder,
                top_bid: amount,
                bidders: [bidder, Pubkey::default(), Pubkey::default()],
                bidder_count: 1,
                locked: false,
                secs: 0,
                claimed: false,
                rent_payer: bidder,
                bump,
            };
            (slot, None)
        }
        Some(mut slot) => {
            let prev = accs.prev_player.as_ref().map(|a| a.to_account_info());
            auction::refund_previous(
                slot.top_bidder,
                slot.top_bid,
                &bidder,
                &accs.player.to_account_info(),
                prev.as_ref(),
            )?;
            let refunded = Some(slot.top_bidder);
            auction::note_bidder(&mut slot, bidder);
            slot.top_bidder = bidder;
            slot.top_bid = amount;
            (slot, refunded)
        }
    };

    util::store(&accs.slot.to_account_info(), &slot)?;
    util::store(&accs.period.to_account_info(), &period)?;

    emit_cpi!(BidPlaced {
        user: bidder,
        p,
        i,
        amount,
        refunded,
        refund_amount: old_top,
    });
    Ok(())
}
