use anchor_lang::prelude::*;
use anchor_spl::token::{self, InitializeAccount3, Mint, Token};

use crate::bands::BAND_COUNT;
use crate::constants::{CONFIG_SEED, ESCROW_SEED, ORACLE_FEED, PARAMS, RULEBOOK_VERSION, USDC_DECIMALS};
use crate::errors::PricelandError;
use crate::program::Priceland;
use crate::state::{Config, Ledger, CONFIG_SPACE};
use crate::util;

/// SPL Token account size.
const TOKEN_ACCOUNT_LEN: usize = 165;

#[derive(Accounts)]
pub struct AdminInitialize<'info> {
    /// Must be the program's upgrade authority, so nobody can front-run initialization.
    #[account(mut)]
    pub admin: Signer<'info>,

    /// CHECK: created here; `AlreadyInitialized` if it exists. Address fixed by seeds.
    #[account(mut, seeds = [CONFIG_SEED], bump)]
    pub config: UncheckedAccount<'info>,

    /// CHECK: escrow token account, created here with the Config PDA as its authority.
    #[account(mut, seeds = [ESCROW_SEED], bump)]
    pub escrow: UncheckedAccount<'info>,

    /// Demo USDC mint, pinned in Config forever.
    #[account(mint::decimals = USDC_DECIMALS, mint::token_program = token_program)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, Priceland>,
    pub program_data: Account<'info, ProgramData>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<AdminInitialize>, ath_band_seed: u16) -> Result<()> {
    let accs = &ctx.accounts;

    // CONTRACT `Initialize`: `AlreadyInitialized` first.
    require!(!util::exists(&accs.config)?, PricelandError::AlreadyInitialized);
    require!(
        accs.program_data.upgrade_authority_address == Some(accs.admin.key()),
        PricelandError::Unauthorized
    );
    require!(ath_band_seed < BAND_COUNT, PricelandError::InvalidBand);

    let config_bump = ctx.bumps.config;
    let escrow_bump = ctx.bumps.escrow;

    util::create_pda(
        &accs.admin.to_account_info(),
        &accs.config.to_account_info(),
        CONFIG_SPACE,
        &crate::ID,
        &[CONFIG_SEED, &[config_bump]],
    )?;

    util::create_pda(
        &accs.admin.to_account_info(),
        &accs.escrow.to_account_info(),
        TOKEN_ACCOUNT_LEN,
        &token::ID,
        &[ESCROW_SEED, &[escrow_bump]],
    )?;
    token::initialize_account3(CpiContext::new(
        Token::id(),
        InitializeAccount3 {
            account: accs.escrow.to_account_info(),
            mint: accs.usdc_mint.to_account_info(),
            authority: accs.config.to_account_info(),
        },
    ))?;

    let config = Config {
        admin: accs.admin.key(),
        usdc_mint: accs.usdc_mint.key(),
        oracle_feed: ORACLE_FEED,
        escrow: accs.escrow.key(),
        params: PARAMS,
        rulebook_version: RULEBOOK_VERSION.to_string(),
        ath_band: ath_band_seed,
        last_obs: None,
        ledger: Ledger::default(),
        paused: false,
        bump: config_bump,
        escrow_bump,
    };
    util::store(&accs.config.to_account_info(), &config)
}
