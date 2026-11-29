//! LiteSVM harness for the `priceland` program.
//!
//! - Loads `target/deploy/priceland.so` (run `anchor build` first).
//! - Users are names mapped to fresh keypairs; each gets SOL and a demo-USDC token account.
//! - `Fund` mints demo USDC with the harness-held mint authority.
//! - `now` is set by writing the Clock sysvar.
//! - Oracle rounds are written as Chainlink OCR2 feed accounts at the devnet feed address,
//!   using a snapshot of the real devnet account as the template.

use std::collections::BTreeMap;
use std::path::PathBuf;

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::{AccountDeserialize, Discriminator, InstructionData, ToAccountMetas};
use anchor_spl::token::spl_token;
use base64::Engine;
use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_clock::Clock;
use solana_instruction_error::InstructionError;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_program_pack::Pack;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

use priceland::constants::{
    CHAINLINK_STORE_PROGRAM_ID, CONFIG_SEED, ESCROW_SEED, ORACLE_FEED, PERIOD_SEED, PLAYER_SEED,
    SLOT_SEED,
};
use priceland::state::{Config, Period, Player, Slot};

pub use priceland::constants::PARAMS;

pub const PROGRAM_ID: Pubkey = priceland::ID;
pub const SOL: u64 = 1_000_000_000;
pub const BPF_LOADER_UPGRADEABLE: Pubkey =
    anchor_lang::prelude::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

pub type TxResult = Result<TransactionMetadata, FailedTransactionMetadata>;

pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn program_so() -> PathBuf {
    repo_root().join("target/deploy/priceland.so")
}

/// `rulebook/errors.json` as name -> code.
pub fn rulebook_errors() -> BTreeMap<String, u32> {
    let text = std::fs::read_to_string(repo_root().join("rulebook/errors.json")).unwrap();
    let json: serde_json::Value = serde_json::from_str(&text).unwrap();
    json["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (
                e["name"].as_str().unwrap().to_string(),
                u32::try_from(e["code"].as_u64().unwrap()).unwrap(),
            )
        })
        .collect()
}

/// Rule error code by name (`PricelandError` variant).
pub fn err(e: priceland::errors::PricelandError) -> u32 {
    u32::from(e)
}

/// Anchor framework error code.
pub fn anchor_err(e: anchor_lang::error::ErrorCode) -> u32 {
    u32::from(e)
}

/// The custom error code of a failed transaction, if any.
pub fn custom_code(res: &TxResult) -> Option<u32> {
    match res {
        Ok(_) => None,
        Err(f) => match &f.err {
            TransactionError::InstructionError(_, InstructionError::Custom(c)) => Some(*c),
            _ => None,
        },
    }
}

#[track_caller]
pub fn assert_code(res: &TxResult, code: u32) {
    match res {
        Ok(_) => panic!("expected error {code}, transaction succeeded"),
        Err(f) => assert_eq!(
            custom_code(res),
            Some(code),
            "expected error {code}, got {:?}\nlogs:\n{}",
            f.err,
            f.meta.logs.join("\n")
        ),
    }
}

#[track_caller]
pub fn assert_ok(res: &TxResult) -> &TransactionMetadata {
    match res {
        Ok(m) => m,
        Err(f) => panic!(
            "transaction failed: {:?}\nlogs:\n{}",
            f.err,
            f.meta.logs.join("\n")
        ),
    }
}

pub fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[CONFIG_SEED], &PROGRAM_ID).0
}
pub fn escrow_pda() -> Pubkey {
    Pubkey::find_program_address(&[ESCROW_SEED], &PROGRAM_ID).0
}
pub fn period_pda(p: u32) -> Pubkey {
    Pubkey::find_program_address(&[PERIOD_SEED, &p.to_le_bytes()], &PROGRAM_ID).0
}
pub fn slot_pda(p: u32, i: u16) -> Pubkey {
    Pubkey::find_program_address(&[SLOT_SEED, &p.to_le_bytes(), &i.to_le_bytes()], &PROGRAM_ID).0
}
pub fn player_pda(user: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[PLAYER_SEED, user.as_ref()], &PROGRAM_ID).0
}
pub fn event_authority() -> Pubkey {
    Pubkey::find_program_address(&[b"__event_authority"], &PROGRAM_ID).0
}
pub fn program_data_address() -> Pubkey {
    Pubkey::find_program_address(&[PROGRAM_ID.as_ref()], &BPF_LOADER_UPGRADEABLE).0
}

/// `T(p)`.
pub fn t(p: u32) -> i64 {
    PARAMS.genesis + i64::from(p) * i64::try_from(PARAMS.period_len).unwrap()
}

/// `period(t)` for `t >= genesis`.
pub fn period_of(time: i64) -> i64 {
    (time - PARAMS.genesis).div_euclid(i64::try_from(PARAMS.period_len).unwrap())
}

pub struct Env {
    pub svm: LiteSVM,
    /// Fee payer for every transaction, so user SOL balances never matter.
    pub payer: Keypair,
    pub mint: Pubkey,
    pub mint_authority: Keypair,
    pub users: BTreeMap<String, Keypair>,
    pub tokens: BTreeMap<String, Pubkey>,
    /// Highest compute units seen per instruction name.
    pub cu: BTreeMap<String, u64>,
    feed_template: Vec<u8>,
    feed_lamports: u64,
    round_id: u32,
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

impl Env {
    /// A VM with the program loaded, `admin` as its upgrade authority and a demo-USDC mint.
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        let so = program_so();
        svm.add_program_from_file(PROGRAM_ID, &so)
            .unwrap_or_else(|e| panic!("load {}: {e:?} (run `anchor build` first)", so.display()));

        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 1_000 * SOL).unwrap();

        let mint_authority = Keypair::new();
        let mint = Keypair::new().pubkey();
        let mut mint_data = vec![0u8; spl_token::state::Mint::LEN];
        spl_token::state::Mint::pack(
            spl_token::state::Mint {
                mint_authority: Some(mint_authority.pubkey()).into(),
                supply: 0,
                decimals: 6,
                is_initialized: true,
                freeze_authority: None.into(),
            },
            &mut mint_data,
        )
        .unwrap();
        let lamports = svm.minimum_balance_for_rent_exemption(mint_data.len());
        svm.set_account(
            mint,
            Account {
                lamports,
                data: mint_data,
                owner: spl_token::ID,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();

        let fixture = load_feed_fixture();
        let mut env = Env {
            svm,
            payer,
            mint,
            mint_authority,
            users: BTreeMap::new(),
            tokens: BTreeMap::new(),
            cu: BTreeMap::new(),
            feed_template: fixture.0,
            feed_lamports: fixture.1,
            round_id: 1,
        };
        let admin = env.user("admin").pubkey();
        env.set_upgrade_authority(Some(admin));
        env
    }

    /// Rewrites the ProgramData account's upgrade authority.
    pub fn set_upgrade_authority(&mut self, authority: Option<Pubkey>) {
        let addr = program_data_address();
        let mut acc = self.svm.get_account(&addr).unwrap();
        // bincode UpgradeableLoaderState::ProgramData: u32 tag, u64 slot, Option<Pubkey>.
        match authority {
            Some(a) => {
                acc.data[12] = 1;
                acc.data[13..45].copy_from_slice(a.as_ref());
            }
            None => {
                acc.data[12] = 0;
                acc.data[13..45].fill(0);
            }
        }
        self.svm.set_account(addr, acc).unwrap();
    }

    /// The keypair for `name`, created on first use with SOL and an empty token account.
    pub fn user(&mut self, name: &str) -> &Keypair {
        if !self.users.contains_key(name) {
            let kp = Keypair::new();
            self.svm.airdrop(&kp.pubkey(), 100 * SOL).unwrap();
            let token = self.new_token_account(&kp.pubkey(), &self.mint.clone(), 0);
            self.tokens.insert(name.to_string(), token);
            self.users.insert(name.to_string(), kp);
        }
        &self.users[name]
    }

    pub fn key(&mut self, name: &str) -> Pubkey {
        self.user(name).pubkey()
    }

    pub fn token(&mut self, name: &str) -> Pubkey {
        self.user(name);
        self.tokens[name]
    }

    /// Writes a token account directly (used for wrong-mint tests and user wallets).
    pub fn new_token_account(&mut self, owner: &Pubkey, mint: &Pubkey, amount: u64) -> Pubkey {
        let addr = Keypair::new().pubkey();
        let mut data = vec![0u8; spl_token::state::Account::LEN];
        spl_token::state::Account::pack(
            spl_token::state::Account {
                mint: *mint,
                owner: *owner,
                amount,
                delegate: None.into(),
                state: spl_token::state::AccountState::Initialized,
                is_native: None.into(),
                delegated_amount: 0,
                close_authority: None.into(),
            },
            &mut data,
        )
        .unwrap();
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm
            .set_account(
                addr,
                Account {
                    lamports,
                    data,
                    owner: spl_token::ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
        addr
    }

    /// CONTRACT `Fund`: mints demo USDC to the user's wallet.
    pub fn fund(&mut self, name: &str, amount: u64) {
        let to = self.token(name);
        let ix = spl_token::instruction::mint_to(
            &spl_token::ID,
            &self.mint,
            &to,
            &self.mint_authority.pubkey(),
            &[],
            amount,
        )
        .unwrap();
        let auth = self.mint_authority.insecure_clone();
        let res = self.send_raw(vec![ix], &[&auth]);
        assert_ok(&res);
    }

    /// Sends lamports to an address that has no account yet (a pre-funded PDA).
    pub fn prefund(&mut self, address: Pubkey, lamports: u64) {
        let mut acc = self.svm.get_account(&address).unwrap_or_default();
        acc.lamports += lamports;
        self.svm.set_account(address, acc).unwrap();
    }

    pub fn set_now(&mut self, now: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp = now;
        self.svm.set_sysvar(&clock);
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    /// Sends a transaction paid by the harness payer, with a fresh blockhash.
    pub fn send_raw(&mut self, ixs: Vec<Instruction>, signers: &[&Keypair]) -> TxResult {
        self.svm.expire_blockhash();
        let mut all: Vec<&Keypair> = vec![&self.payer];
        all.extend_from_slice(signers);
        let msg = Message::new(&ixs, Some(&self.payer.pubkey()));
        let tx = Transaction::new(&all, msg, self.svm.latest_blockhash());
        self.svm.send_transaction(tx)
    }

    /// Sends one program instruction and records its compute units under `label`.
    pub fn send(&mut self, label: &str, ix: Instruction, signers: &[&Keypair]) -> TxResult {
        let res = self.send_raw(vec![ix], signers);
        if let Ok(meta) = &res {
            let e = self.cu.entry(label.to_string()).or_insert(0);
            *e = (*e).max(meta.compute_units_consumed);
        }
        res
    }

    fn signer(&mut self, name: &str) -> Keypair {
        self.user(name).insecure_clone()
    }

    // ----- instruction builders -----

    pub fn ix_initialize(&mut self, admin: &str, ath_band_seed: u16, mint: Pubkey) -> Instruction {
        let admin = self.key(admin);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::AdminInitialize {
                admin,
                config: config_pda(),
                escrow: escrow_pda(),
                usdc_mint: mint,
                program: PROGRAM_ID,
                program_data: program_data_address(),
                token_program: spl_token::ID,
                system_program: anchor_lang::system_program::ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::AdminInitialize { ath_band_seed }.data(),
        }
    }

    pub fn initialize(&mut self, admin: &str, ath_band_seed: u16) -> TxResult {
        let mint = self.mint;
        let ix = self.ix_initialize(admin, ath_band_seed, mint);
        let s = self.signer(admin);
        self.send("admin_initialize", ix, &[&s])
    }

    pub fn ix_register(&mut self, name: &str) -> Instruction {
        let user = self.key(name);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::UserRegister {
                user,
                player: player_pda(&user),
                system_program: anchor_lang::system_program::ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::UserRegister {}.data(),
        }
    }

    pub fn register(&mut self, name: &str) -> TxResult {
        let ix = self.ix_register(name);
        let s = self.signer(name);
        self.send("user_register", ix, &[&s])
    }

    pub fn ix_open_period(&mut self, p: u32) -> Instruction {
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::PublicOpenPeriod {
                payer: self.payer.pubkey(),
                config: config_pda(),
                period: period_pda(p),
                system_program: anchor_lang::system_program::ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::PublicOpenPeriod { p }.data(),
        }
    }

    pub fn open_period(&mut self, p: u32) -> TxResult {
        let ix = self.ix_open_period(p);
        self.send("public_open_period", ix, &[])
    }

    /// The previous top bidder's Player when the caller is not the top bidder.
    fn prev_player_for(&mut self, caller: &Pubkey, p: u32, i: u16) -> Option<Pubkey> {
        match self.slot(p, i) {
            Some(slot) if slot.top_bidder != *caller => Some(player_pda(&slot.top_bidder)),
            _ => None,
        }
    }

    pub fn ix_bid(&mut self, name: &str, p: u32, i: u16, amount: u64) -> Instruction {
        let bidder = self.key(name);
        let prev_player = self.prev_player_for(&bidder, p, i);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::UserBid {
                bidder,
                config: config_pda(),
                player: player_pda(&bidder),
                period: period_pda(p),
                slot: slot_pda(p, i),
                prev_player,
                bidder_token: self.token(name),
                escrow: escrow_pda(),
                usdc_mint: self.mint,
                token_program: spl_token::ID,
                system_program: anchor_lang::system_program::ID,
                event_authority: event_authority(),
                program: PROGRAM_ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::UserBid { p, i, amount }.data(),
        }
    }

    pub fn bid(&mut self, name: &str, p: u32, i: u16, amount: u64) -> TxResult {
        let ix = self.ix_bid(name, p, i, amount);
        let s = self.signer(name);
        self.send("user_bid", ix, &[&s])
    }

    pub fn ix_lock(&mut self, name: &str, p: u32, i: u16, max_cost: u64) -> Instruction {
        let locker = self.key(name);
        let prev_player = self.prev_player_for(&locker, p, i);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::UserLock {
                locker,
                config: config_pda(),
                player: player_pda(&locker),
                period: period_pda(p),
                slot: slot_pda(p, i),
                prev_player,
                locker_token: self.token(name),
                escrow: escrow_pda(),
                usdc_mint: self.mint,
                token_program: spl_token::ID,
                event_authority: event_authority(),
                program: PROGRAM_ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::UserLock { p, i, max_cost }.data(),
        }
    }

    pub fn lock(&mut self, name: &str, p: u32, i: u16, max_cost: u64) -> TxResult {
        let ix = self.ix_lock(name, p, i, max_cost);
        let s = self.signer(name);
        self.send("user_lock", ix, &[&s])
    }

    /// The remaining accounts a keeper passes: `[period(q), slot(q, b)]` for `q0` and `q0 + 1`.
    pub fn checkpoint_accounts(&mut self) -> Vec<AccountMeta> {
        let Some(last) = self.config().last_obs else {
            return vec![];
        };
        let q0 = u32::try_from(period_of(last.time.max(PARAMS.genesis))).unwrap();
        let mut metas = vec![];
        for q in [q0, q0 + 1] {
            metas.push(AccountMeta::new(period_pda(q), false));
            metas.push(AccountMeta::new(slot_pda(q, last.band), false));
        }
        metas
    }

    pub fn ix_checkpoint(&mut self, remaining: Vec<AccountMeta>) -> Instruction {
        let mut accounts = priceland::accounts::PublicCheckpoint {
            config: config_pda(),
            oracle_feed: ORACLE_FEED,
            event_authority: event_authority(),
            program: PROGRAM_ID,
        }
        .to_account_metas(None);
        accounts.extend(remaining);
        Instruction {
            program_id: PROGRAM_ID,
            accounts,
            data: priceland::instruction::PublicCheckpoint {}.data(),
        }
    }

    /// Writes a feed round with `price` and `time`, then checkpoints with the keeper's accounts.
    pub fn checkpoint(&mut self, price: i128, time: u32) -> TxResult {
        self.write_feed(price, time);
        let remaining = self.checkpoint_accounts();
        let ix = self.ix_checkpoint(remaining);
        self.send("public_checkpoint", ix, &[])
    }

    pub fn ix_claim(&mut self, name: &str, p: u32, i: u16) -> Instruction {
        let owner = self.key(name);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::OwnerClaimRent {
                owner,
                config: config_pda(),
                period: period_pda(p),
                slot: slot_pda(p, i),
                owner_token: self.token(name),
                escrow: escrow_pda(),
                usdc_mint: self.mint,
                token_program: spl_token::ID,
                event_authority: event_authority(),
                program: PROGRAM_ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::OwnerClaimRent { p, i }.data(),
        }
    }

    pub fn claim(&mut self, name: &str, p: u32, i: u16) -> TxResult {
        let ix = self.ix_claim(name, p, i);
        let s = self.signer(name);
        self.send("owner_claim_rent", ix, &[&s])
    }

    pub fn ix_withdraw_refund(&mut self, name: &str) -> Instruction {
        let user = self.key(name);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::UserWithdrawRefund {
                user,
                config: config_pda(),
                player: player_pda(&user),
                user_token: self.token(name),
                escrow: escrow_pda(),
                usdc_mint: self.mint,
                token_program: spl_token::ID,
                event_authority: event_authority(),
                program: PROGRAM_ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::UserWithdrawRefund {}.data(),
        }
    }

    pub fn withdraw_refund(&mut self, name: &str) -> TxResult {
        let ix = self.ix_withdraw_refund(name);
        let s = self.signer(name);
        self.send("user_withdraw_refund", ix, &[&s])
    }

    pub fn ix_sweep(&mut self, p: u32) -> Instruction {
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::PublicSweepPeriod {
                config: config_pda(),
                period: period_pda(p),
                event_authority: event_authority(),
                program: PROGRAM_ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::PublicSweepPeriod { p }.data(),
        }
    }

    pub fn sweep(&mut self, p: u32) -> TxResult {
        let ix = self.ix_sweep(p);
        self.send("public_sweep_period", ix, &[])
    }

    pub fn ix_withdraw_treasury(&mut self, name: &str, amount: u64) -> Instruction {
        let admin = self.key(name);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::AdminWithdrawTreasury {
                admin,
                config: config_pda(),
                admin_token: self.token(name),
                escrow: escrow_pda(),
                usdc_mint: self.mint,
                token_program: spl_token::ID,
                event_authority: event_authority(),
                program: PROGRAM_ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::AdminWithdrawTreasury { amount }.data(),
        }
    }

    pub fn withdraw_treasury(&mut self, name: &str, amount: u64) -> TxResult {
        let ix = self.ix_withdraw_treasury(name, amount);
        let s = self.signer(name);
        self.send("admin_withdraw_treasury", ix, &[&s])
    }

    pub fn ix_set_paused(&mut self, name: &str, paused: bool) -> Instruction {
        let admin = self.key(name);
        Instruction {
            program_id: PROGRAM_ID,
            accounts: priceland::accounts::AdminSetPaused {
                admin,
                config: config_pda(),
                event_authority: event_authority(),
                program: PROGRAM_ID,
            }
            .to_account_metas(None),
            data: priceland::instruction::AdminSetPaused { paused }.data(),
        }
    }

    pub fn set_paused(&mut self, name: &str, paused: bool) -> TxResult {
        let ix = self.ix_set_paused(name, paused);
        let s = self.signer(name);
        self.send("admin_set_paused", ix, &[&s])
    }

    // ----- oracle fixture -----

    /// The feed template with `answer` and `timestamp` replaced and the round id bumped.
    pub fn feed_data(&mut self, price: i128, time: u32) -> Vec<u8> {
        use priceland::oracle::{ANSWER_OFFSET, LATEST_ROUND_ID_OFFSET, TIMESTAMP_OFFSET};
        self.round_id += 1;
        let mut data = self.feed_template.clone();
        data[LATEST_ROUND_ID_OFFSET..LATEST_ROUND_ID_OFFSET + 4]
            .copy_from_slice(&self.round_id.to_le_bytes());
        data[TIMESTAMP_OFFSET..TIMESTAMP_OFFSET + 4].copy_from_slice(&time.to_le_bytes());
        data[ANSWER_OFFSET..ANSWER_OFFSET + 16].copy_from_slice(&price.to_le_bytes());
        data
    }

    pub fn write_account(&mut self, address: Pubkey, owner: Pubkey, data: Vec<u8>) {
        let lamports = self.feed_lamports;
        self.svm
            .set_account(
                address,
                Account {
                    lamports,
                    data,
                    owner,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
    }

    /// Writes a Chainlink round at the devnet feed address.
    pub fn write_feed(&mut self, price: i128, time: u32) {
        let data = self.feed_data(price, time);
        self.write_account(ORACLE_FEED, CHAINLINK_STORE_PROGRAM_ID, data);
    }

    // ----- state readers -----

    pub fn read<T: AccountDeserialize>(&self, address: &Pubkey) -> Option<T> {
        let acc = self.svm.get_account(address)?;
        if acc.owner != PROGRAM_ID || acc.data.is_empty() {
            return None;
        }
        Some(T::try_deserialize(&mut &acc.data[..]).unwrap())
    }

    pub fn config(&self) -> Config {
        self.read(&config_pda()).expect("config not initialized")
    }
    pub fn period(&self, p: u32) -> Option<Period> {
        self.read(&period_pda(p))
    }
    pub fn slot(&self, p: u32, i: u16) -> Option<Slot> {
        self.read(&slot_pda(p, i))
    }
    pub fn player(&mut self, name: &str) -> Option<Player> {
        let k = self.key(name);
        self.read(&player_pda(&k))
    }

    pub fn token_balance(&self, address: &Pubkey) -> u64 {
        let acc = self.svm.get_account(address).unwrap();
        spl_token::state::Account::unpack(&acc.data).unwrap().amount
    }
    pub fn wallet(&mut self, name: &str) -> u64 {
        let t = self.token(name);
        self.token_balance(&t)
    }
    pub fn escrow(&self) -> u64 {
        self.token_balance(&escrow_pda())
    }

    /// Name of a user key, for vector comparisons.
    pub fn name_of(&self, key: &Pubkey) -> Option<String> {
        self.users
            .iter()
            .find(|(_, kp)| kp.pubkey() == *key)
            .map(|(n, _)| n.clone())
    }

    /// CONTRACT invariants 1-3 over every program account (invariant 3 as `escrow >=`).
    pub fn check_invariants(&self) {
        let Some(config) = self.read::<Config>(&config_pda()) else {
            return;
        };
        let mut liabilities: u128 = u128::from(config.ledger.treasury) + u128::from(config.ledger.event_pool);
        for (_, acc) in self.svm.get_program_accounts(&PROGRAM_ID) {
            let disc = &acc.data[..8];
            if disc == Player::DISCRIMINATOR {
                let pl = Player::try_deserialize(&mut &acc.data[..]).unwrap();
                liabilities += u128::from(pl.refund_amount);
            } else if disc == Period::DISCRIMINATOR {
                let pe = Period::try_deserialize(&mut &acc.data[..]).unwrap();
                assert!(pe.owned_secs + pe.unowned_secs <= PARAMS.period_len, "invariant 2");
                if pe.settled {
                    assert!(pe.claimed_total <= pe.entitlement, "invariant 1");
                    let swept = if pe.swept { pe.entitlement - pe.claimed_total } else { 0 };
                    assert!(
                        u128::from(pe.claimed_total)
                            + u128::from(pe.pool - pe.entitlement)
                            + u128::from(swept)
                            <= u128::from(pe.pool),
                        "invariant 1"
                    );
                    if !pe.swept {
                        liabilities += u128::from(pe.entitlement - pe.claimed_total);
                    }
                } else {
                    liabilities += u128::from(pe.sum_top);
                }
            }
        }
        assert!(
            u128::from(self.escrow()) >= liabilities,
            "invariant 3: escrow {} < liabilities {liabilities}",
            self.escrow()
        );
    }

    /// Initialize, then register and fund the given users.
    pub fn setup(&mut self, ath_band_seed: u16, users: &[(&str, u64)]) {
        self.set_now(PARAMS.genesis);
        assert_ok(&self.initialize("admin", ath_band_seed));
        for (name, amount) in users {
            assert_ok(&self.register(name));
            if *amount > 0 {
                self.fund(name, *amount);
            }
        }
    }
}

/// The devnet feed snapshot: (account data, lamports).
pub fn load_feed_fixture() -> (Vec<u8>, u64) {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/chainlink-btc-usd-devnet.json");
    let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let data = base64::engine::general_purpose::STANDARD
        .decode(json["dataBase64"].as_str().unwrap())
        .unwrap();
    (data, json["lamports"].as_u64().unwrap())
}
