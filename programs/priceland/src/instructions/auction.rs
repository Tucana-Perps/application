//! Shared pieces of `user_bid` and `user_lock`.

use anchor_lang::prelude::*;

use crate::constants::PLAYER_SEED;
use crate::math;
use crate::state::{Player, Slot};
use crate::util;

/// Credits `old_top` to the previous top bidder's refund balance. When the previous top bidder
/// is the caller, their own `player` account is credited and `prev_player` is ignored (so the
/// same account is never passed twice). Otherwise `prev_player` must be the previous bidder's
/// Player PDA, checked against its stored canonical bump.
pub fn refund_previous<'info>(
    old_bidder: Pubkey,
    old_top: u64,
    caller: &Pubkey,
    player: &AccountInfo<'info>,
    prev_player: Option<&AccountInfo<'info>>,
) -> Result<()> {
    let target = if old_bidder == *caller {
        player
    } else {
        let info = prev_player.ok_or(ErrorCode::AccountNotEnoughKeys)?;
        let state: Player = util::load(info)?;
        let expected = Pubkey::create_program_address(
            &[PLAYER_SEED, old_bidder.as_ref(), &[state.bump]],
            &crate::ID,
        )
        .map_err(|_| ErrorCode::ConstraintSeeds)?;
        require_keys_eq!(*info.key, expected, ErrorCode::ConstraintSeeds);
        info
    };
    let mut state: Player = util::load(target)?;
    state.refund_amount = math::add(state.refund_amount, old_top)?;
    util::store(target, &state)
}

/// Appends `bidder` to the first three distinct bidders.
pub fn note_bidder(slot: &mut Slot, bidder: Pubkey) {
    let count = usize::from(slot.bidder_count).min(slot.bidders.len());
    let known = slot.bidders[..count].contains(&bidder);
    if !known && count < slot.bidders.len() {
        slot.bidders[count] = bidder;
        slot.bidder_count = slot.bidder_count.saturating_add(1);
    }
}

/// A loaded slot must be the one its seeds name.
pub fn check_slot_identity(slot: &Slot, p: u32, i: u16, bump: u8) -> Result<()> {
    require!(
        slot.p == p && slot.i == i && slot.bump == bump,
        ErrorCode::ConstraintSeeds
    );
    Ok(())
}
