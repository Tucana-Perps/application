//! Prints the IDL entries for accounts the program creates by hand (Period, Slot, Player).
//! Anchor's IDL only lists accounts that appear as typed accounts in an instruction, and these
//! are created and loaded manually so that the program returns the rulebook's error codes.
//! `packages/client-solana/scripts/generate.mjs` merges this output into the IDL before running
//! Codama, so the generated client gets decoders for them without anyone hand-writing a layout.
//!
//! Run: cargo test -p priceland --features idl-build --test export_idl_accounts -- --nocapture
#![cfg(feature = "idl-build")]

use anchor_lang::{Discriminator, IdlBuild};
use priceland::state::{Period, Player, Slot};

fn entry<T: IdlBuild + Discriminator>() -> serde_json::Value {
    let ty = T::create_type().expect("account type has an IDL definition");
    serde_json::json!({
        "account": { "name": ty.name, "discriminator": T::DISCRIMINATOR },
        "type": ty,
    })
}

#[test]
fn export_idl_accounts() {
    let out = serde_json::json!([entry::<Period>(), entry::<Slot>(), entry::<Player>()]);
    println!("IDL_ACCOUNTS_BEGIN{}IDL_ACCOUNTS_END", out);
}
