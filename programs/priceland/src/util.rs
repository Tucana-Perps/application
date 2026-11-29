//! Shared helpers: optional program accounts, explicit PDA creation, token moves, settlement.
//!
//! Accounts that may legitimately not exist yet (Config before init, Player before register,
//! Period before open, Slot before its first bid) are taken as `UncheckedAccount` with a seeds
//! constraint, so the handler can return the rulebook error (`NotRegistered`, `PeriodNotOpen`,
//! `NoTopBid`, ...) in the contract's check order instead of a generic Anchor error. They are
//! read through `load`, which checks owner and discriminator, and created only by `create_pda`
//! inside the one instruction that owns their creation. There is no `init_if_needed`.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_lang::{AccountDeserialize, AccountSerialize, Discriminator};
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::CONFIG_SEED;
use crate::errors::PricelandError;
use crate::math;
use crate::state::{Config, Period};

/// Whether a PDA holds one of this program's accounts. A missing account is system-owned with
/// no data (it may hold lamports someone sent there).
pub fn exists(info: &AccountInfo) -> Result<bool> {
    if *info.owner == crate::ID {
        Ok(true)
    } else if *info.owner == system_program::ID && info.data_is_empty() {
        Ok(false)
    } else {
        Err(ErrorCode::AccountOwnedByWrongProgram.into())
    }
}

/// Deserializes a program account, checking owner and discriminator.
pub fn load<T: AccountDeserialize + Discriminator>(info: &AccountInfo) -> Result<T> {
    require_keys_eq!(*info.owner, crate::ID, ErrorCode::AccountOwnedByWrongProgram);
    let data = info.try_borrow_data()?;
    T::try_deserialize(&mut &data[..])
}

/// Loads `info` if it exists.
pub fn load_optional<T: AccountDeserialize + Discriminator>(info: &AccountInfo) -> Result<Option<T>> {
    if exists(info)? {
        Ok(Some(load::<T>(info)?))
    } else {
        Ok(None)
    }
}

/// Serializes a program account back into its data.
pub fn store<T: AccountSerialize>(info: &AccountInfo, value: &T) -> Result<()> {
    require!(info.is_writable, ErrorCode::AccountNotMutable);
    require_keys_eq!(*info.owner, crate::ID, ErrorCode::AccountOwnedByWrongProgram);
    let mut data = info.try_borrow_mut_data()?;
    let mut writer: &mut [u8] = &mut data[..];
    value.try_serialize(&mut writer)
}

/// Creates a PDA owned by `owner` with `space` bytes, paid by `payer`. Same steps as Anchor's
/// `init`, including the pre-funded case (an address that already holds lamports is topped up,
/// allocated and assigned instead of created).
pub fn create_pda<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    space: usize,
    owner: &Pubkey,
    signer_seeds: &[&[u8]],
) -> Result<()> {
    let rent = Rent::get()?;
    let current = target.lamports();
    let signer = &[signer_seeds];
    if current == 0 {
        let lamports = rent.minimum_balance(space);
        system_program::create_account(
            CpiContext::new(
                system_program::ID,
                system_program::CreateAccount {
                    from: payer.clone(),
                    to: target.clone(),
                },
            )
            .with_signer(signer),
            lamports,
            u64::try_from(space).map_err(|_| PricelandError::MathOverflow)?,
            owner,
        )?;
    } else {
        require_keys_neq!(
            *payer.key,
            *target.key,
            ErrorCode::TryingToInitPayerAsProgramAccount
        );
        let required = rent.minimum_balance(space).max(1).saturating_sub(current);
        if required > 0 {
            system_program::transfer(
                CpiContext::new(
                    system_program::ID,
                    system_program::Transfer {
                        from: payer.clone(),
                        to: target.clone(),
                    },
                ),
                required,
            )?;
        }
        system_program::allocate(
            CpiContext::new(
                system_program::ID,
                system_program::Allocate {
                    account_to_allocate: target.clone(),
                },
            )
            .with_signer(signer),
            u64::try_from(space).map_err(|_| PricelandError::MathOverflow)?,
        )?;
        system_program::assign(
            CpiContext::new(
                system_program::ID,
                system_program::Assign {
                    account_to_assign: target.clone(),
                },
            )
            .with_signer(signer),
            owner,
        )?;
    }
    Ok(())
}

/// Moves `amount` from a user's token account into escrow, signed by the user.
pub fn pay_in<'info>(
    from: &Account<'info, TokenAccount>,
    escrow: &Account<'info, TokenAccount>,
    mint: &Account<'info, Mint>,
    authority: &Signer<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::transfer_checked(
        CpiContext::new(
            Token::id(),
            TransferChecked {
                from: from.to_account_info(),
                mint: mint.to_account_info(),
                to: escrow.to_account_info(),
                authority: authority.to_account_info(),
            },
        ),
        amount,
        mint.decimals,
    )
}

/// Moves `amount` out of escrow, signed by the Config PDA.
pub fn pay_out<'info>(
    escrow: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    mint: &Account<'info, Mint>,
    config: &Account<'info, Config>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let bump = [config.bump];
    let seeds: &[&[u8]] = &[CONFIG_SEED, &bump];
    token::transfer_checked(
        CpiContext::new_with_signer(
            Token::id(),
            TransferChecked {
                from: escrow.to_account_info(),
                mint: mint.to_account_info(),
                to: to.to_account_info(),
                authority: config.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        mint.decimals,
    )
}

/// Whether a checkpoint exists at or after the end of period `p`.
pub fn period_covered(config: &Config, p: u32) -> Result<bool> {
    let end = math::period_start(&config.params, p)?
        .checked_add(i128::from(config.params.period_len))
        .ok_or(PricelandError::MathOverflow)?;
    Ok(match config.last_obs {
        Some(obs) => i128::from(obs.time) >= end,
        None => false,
    })
}

/// Result of settling a period, for the `PeriodSettled` event.
pub struct Settlement {
    pub take: u64,
    pub pool: u64,
    pub entitlement: u64,
    pub event_share: u64,
}

/// Settles `period` if it is not settled yet (CONTRACT "Period settlement"). The caller has
/// already checked that the period is covered.
pub fn settle(config: &mut Config, period: &mut Period) -> Result<Option<Settlement>> {
    if period.settled {
        return Ok(None);
    }
    let params = config.params;
    let take = math::mul_div_floor(period.sum_top, params.take_bps, crate::constants::BPS)?;
    let pool = math::sub(period.sum_top, take)?;
    let entitlement = math::mul_div_floor(pool, period.owned_secs, params.period_len)?;
    let event_share = math::sub(pool, entitlement)?;

    config.ledger.treasury = math::add(config.ledger.treasury, take)?;
    config.ledger.event_pool = math::add(config.ledger.event_pool, event_share)?;
    period.settled = true;
    period.pool = pool;
    period.entitlement = entitlement;

    Ok(Some(Settlement {
        take,
        pool,
        entitlement,
        event_share,
    }))
}
