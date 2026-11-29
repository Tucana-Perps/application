use anchor_lang::prelude::*;

use crate::constants::PLAYER_SEED;
use crate::errors::PricelandError;
use crate::state::{Player, PLAYER_SPACE};
use crate::util;

#[derive(Accounts)]
pub struct UserRegister<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    /// CHECK: created here; `AlreadyRegistered` if it exists. Address fixed by seeds.
    #[account(mut, seeds = [PLAYER_SEED, user.key().as_ref()], bump)]
    pub player: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<UserRegister>) -> Result<()> {
    let accs = &ctx.accounts;
    require!(!util::exists(&accs.player)?, PricelandError::AlreadyRegistered);

    let bump = ctx.bumps.player;
    let user_key = accs.user.key();
    util::create_pda(
        &accs.user.to_account_info(),
        &accs.player.to_account_info(),
        PLAYER_SPACE,
        &crate::ID,
        &[PLAYER_SEED, user_key.as_ref(), &[bump]],
    )?;
    util::store(
        &accs.player.to_account_info(),
        &Player {
            refund_amount: 0,
            bump,
        },
    )
}
