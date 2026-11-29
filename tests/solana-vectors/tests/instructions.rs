//! Instruction tests: happy paths, CONTRACT check order, and the security doc 3.8 negative list.

use anchor_lang::error::ErrorCode as AE;
use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::AccountMeta;
use priceland::errors::PricelandError as E;
use solana_signer::Signer;
use solana_vectors::*;

const P: u32 = 10;
/// band(PRICE) == I
const PRICE: i128 = 5_917_390_000_000;
const I: u16 = 4082;
const USDC: u64 = 1_000_000;

fn tt(p: u32, offset: i64) -> i64 {
    t(p) + offset
}

fn u32t(x: i64) -> u32 {
    u32::try_from(x).unwrap()
}

/// Initialized program with alice, bob, carol registered and funded, and period P open.
fn ready() -> Env {
    let mut env = Env::new();
    env.setup(4000, &[("alice", 100 * USDC), ("bob", 100 * USDC), ("carol", 100 * USDC)]);
    env.set_now(tt(P + 1, -24 * 3600));
    assert_ok(&env.open_period(P));
    assert_ok(&env.open_period(P + 1));
    env
}

/// Checkpoint at oracle time `time` with the clock at the same time.
fn cp(env: &mut Env, price: i128, time: i64) -> TxResult {
    env.set_now(time);
    env.checkpoint(price, u32t(time))
}

#[test]
fn error_enum_matches_rulebook() {
    let names = [
        E::AlreadyInitialized, E::Unauthorized, E::Paused, E::AlreadyRegistered, E::NotRegistered,
        E::PeriodAlreadyOpen, E::PeriodNotOpen, E::OutsideOpenWindow, E::InvalidBand,
        E::AuctionClosed, E::SlotLocked, E::BelowMinBid, E::BidTooLow, E::InsufficientFunds,
        E::NotInLockWindow, E::NoTopBid, E::LockCostExceedsMax, E::OracleWrongAccount,
        E::OracleWrongOwner, E::OracleBadDecimals, E::OracleBadAnswer, E::OracleStale,
        E::OracleNotNewer, E::PriceOutOfRange, E::PeriodNotCovered, E::NotWinner,
        E::AlreadyClaimed, E::NothingToRefund, E::AlreadySwept, E::SweepNotAllowed,
        E::InsufficientTreasury, E::MathOverflow,
    ];
    let text = std::fs::read_to_string(repo_root().join("rulebook/errors.json")).unwrap();
    let json: serde_json::Value = serde_json::from_str(&text).unwrap();
    let errors = json["errors"].as_array().unwrap();
    assert_eq!(errors.len(), names.len());
    for (e, j) in names.into_iter().zip(errors) {
        assert_eq!(format!("{e:?}"), j["name"].as_str().unwrap());
        assert_eq!(u64::from(err(e)), j["code"].as_u64().unwrap());
        assert_eq!(e.to_string(), j["message"].as_str().unwrap());
    }
}

#[test]
fn params_match_rulebook() {
    let text = std::fs::read_to_string(repo_root().join("rulebook/params/solana-devnet.json")).unwrap();
    let j: serde_json::Value = serde_json::from_str(&text).unwrap();
    let n = |v: &serde_json::Value| v.as_str().unwrap().parse::<u64>().unwrap();
    assert_eq!(PARAMS.genesis, j["genesis"].as_str().unwrap().parse::<i64>().unwrap());
    assert_eq!(PARAMS.period_len, n(&j["periodLen"]));
    assert_eq!(PARAMS.open_ahead_periods, n(&j["openAheadPeriods"]));
    assert_eq!(PARAMS.lock_window_secs, n(&j["lockWindowSecs"]));
    assert_eq!(PARAMS.min_bid, n(&j["minBid"]));
    assert_eq!(PARAMS.raise.max_raise_bps, n(&j["raise"]["maxRaiseBps"]));
    let bd = j["raise"]["bidderDiscountBps"].as_object().unwrap();
    assert_eq!(bd.len(), PARAMS.raise.bidder_discount_bps.len());
    for step in PARAMS.raise.bidder_discount_bps {
        assert_eq!(n(&bd[&step.count.to_string()]), step.bps);
    }
    let dd = j["raise"]["distanceDiscountBps"].as_array().unwrap();
    assert_eq!(dd.len(), PARAMS.raise.distance_discount_bps.len());
    for (step, js) in PARAMS.raise.distance_discount_bps.iter().zip(dd) {
        assert_eq!(step.max_distance, n(&js["maxDistance"]));
        assert_eq!(step.bps, n(&js["bps"]));
    }
    assert_eq!(PARAMS.lock_multiplier_bps, n(&j["lockMultiplierBps"]));
    assert_eq!(PARAMS.lock_fee_bps, n(&j["lockFeeBps"]));
    assert_eq!(PARAMS.take_bps, n(&j["takeBps"]));
    assert_eq!(PARAMS.max_gap_secs, n(&j["maxGapSecs"]));
    assert_eq!(PARAMS.max_staleness_secs, n(&j["maxStalenessSecs"]));
    assert_eq!(PARAMS.sweep_delay_secs, n(&j["sweepDelaySecs"]));
    assert_eq!(PARAMS.bands.p0, n(&j["bands"]["p0"]));
    assert_eq!(PARAMS.bands.r, n(&j["bands"]["r"]));
    assert_eq!(PARAMS.bands.scale, n(&j["bands"]["scale"]));
    assert_eq!(PARAMS.bands.band_count, n(&j["bands"]["bandCount"]));
    assert_eq!(priceland::constants::ORACLE_FEED.to_string(), j["oracle"]["feed"].as_str().unwrap());
    assert_eq!(
        priceland::constants::CHAINLINK_STORE_PROGRAM_ID.to_string(),
        j["oracle"]["program"].as_str().unwrap()
    );
    assert_eq!(u64::from(priceland::constants::ORACLE_DECIMALS), j["oracle"]["decimals"].as_u64().unwrap());
    assert_eq!(u64::from(priceland::constants::USDC_DECIMALS), j["usdc"]["decimals"].as_u64().unwrap());
    let version = std::fs::read_to_string(repo_root().join("rulebook/VERSION")).unwrap();
    assert_eq!(priceland::constants::RULEBOOK_VERSION, version.trim());
}

#[test]
fn feed_fixture_decodes_like_chainlink_sdk() {
    // Values decoded independently from the real devnet account with the field layout of
    // chainlink_solana 2.0.8 (`Transmissions` header + `Transmission`).
    let (data, _) = load_feed_fixture();
    assert_eq!(data.len(), 248);
    use priceland::oracle::*;
    assert_eq!(data[..8], TRANSMISSIONS_DISCRIMINATOR);
    assert_eq!(data[DECIMALS_OFFSET], 8);
    assert_eq!(u32::from_le_bytes(data[LATEST_ROUND_ID_OFFSET..LATEST_ROUND_ID_OFFSET + 4].try_into().unwrap()), 42_062_748);
    assert_eq!(u32::from_le_bytes(data[LIVE_LENGTH_OFFSET..LIVE_LENGTH_OFFSET + 4].try_into().unwrap()), 1);
    assert_eq!(u32::from_le_bytes(data[TIMESTAMP_OFFSET..TIMESTAMP_OFFSET + 4].try_into().unwrap()), 1_795_870_344);
    assert_eq!(i128::from_le_bytes(data[ANSWER_OFFSET..ANSWER_OFFSET + 16].try_into().unwrap()), 5_917_390_000_000);
    assert_eq!(&data[106..115], b"BTC / USD");

    // The unmodified snapshot is accepted on-chain at its own timestamp.
    let mut env = Env::new();
    env.setup(4000, &[]);
    env.write_account(priceland::constants::ORACLE_FEED, priceland::constants::CHAINLINK_STORE_PROGRAM_ID, data);
    env.set_now(1_795_870_344 + 5);
    let ix = env.ix_checkpoint(vec![]);
    assert_ok(&env.send("public_checkpoint", ix, &[]));
    let obs = env.config().last_obs.unwrap();
    assert_eq!((obs.time, obs.price, obs.band), (1_795_870_344, 5_917_390_000_000, I));
}

#[test]
fn full_round_happy_path() {
    let mut env = ready();
    let escrow0 = env.escrow();
    assert_eq!(escrow0, 0);

    // First bid.
    env.set_now(tt(P, -5000));
    assert_code(&env.bid("alice", P, I, USDC - 1), err(E::BelowMinBid));
    assert_ok(&env.bid("alice", P, I, 2 * USDC));
    let slot = env.slot(P, I).unwrap();
    assert_eq!((slot.top_bid, slot.bidder_count, slot.locked), (2 * USDC, 1, false));
    assert_eq!(env.period(P).unwrap().bid_slot_count, 1);
    assert_eq!(env.wallet("alice"), 98 * USDC);
    env.check_invariants();

    // Outbid: one bidder, no checkpoint -> 10% raise.
    assert_code(&env.bid("bob", P, I, 2_199_999), err(E::BidTooLow));
    assert_ok(&env.bid("bob", P, I, 2_200_000));
    assert_eq!(env.player("alice").unwrap().refund_amount, 2 * USDC);
    assert_eq!(env.period(P).unwrap().sum_top, 2_200_000);
    assert_ok(&env.withdraw_refund("alice"));
    assert_eq!(env.wallet("alice"), 100 * USDC);
    assert_code(&env.withdraw_refund("alice"), err(E::NothingToRefund));

    // Self-raise: two bidders -> 8.75%; own Player is credited.
    assert_code(&env.bid("bob", P, I, 2_392_499), err(E::BidTooLow));
    assert_ok(&env.bid("bob", P, I, 2_392_500));
    assert_eq!(env.player("bob").unwrap().refund_amount, 2_200_000);
    assert_eq!(env.slot(P, I).unwrap().bidder_count, 2);
    env.check_invariants();

    // Lock window and max_cost.
    env.set_now(tt(P, -601));
    assert_code(&env.lock("carol", P, I, 10 * USDC), err(E::NotInLockWindow));
    env.set_now(tt(P, -600));
    // L = ceil(2_392_500 * 1.2) = 2_871_000; F = ceil(L * 5%) = 143_550.
    assert_code(&env.lock("carol", P, I, 3_014_549), err(E::LockCostExceedsMax));
    assert_ok(&env.lock("carol", P, I, 3_014_550));
    let slot = env.slot(P, I).unwrap();
    assert_eq!((slot.top_bid, slot.locked, slot.bidder_count), (2_871_000, true, 3));
    assert_eq!(slot.top_bidder, env.key("carol"));
    assert_eq!(env.config().ledger.treasury, 143_550);
    assert_eq!(env.player("bob").unwrap().refund_amount, 2_200_000 + 2_392_500);
    assert_eq!(env.period(P).unwrap().sum_top, 2_871_000);
    assert_code(&env.bid("alice", P, I, 10 * USDC), err(E::SlotLocked));
    assert_code(&env.lock("alice", P, I, 10 * USDC), err(E::SlotLocked));
    env.check_invariants();

    // Auction close at T(p).
    env.set_now(tt(P, -1));
    assert_ok(&env.bid("alice", P, I + 1, USDC));
    env.set_now(tt(P, 0));
    assert_code(&env.bid("bob", P, I + 1, 2 * USDC), err(E::AuctionClosed));
    assert_code(&env.lock("bob", P, I + 1, 10 * USDC), err(E::AuctionClosed));

    // Checkpoints: the first only records lastObs; later ones credit the previous band.
    assert_ok(&cp(&mut env, PRICE, tt(P, 10)));
    let cfg = env.config();
    assert_eq!(cfg.last_obs.unwrap().band, I);
    assert_eq!(cfg.ath_band, I);
    assert_ok(&cp(&mut env, PRICE, tt(P, 40)));
    assert_eq!(env.slot(P, I).unwrap().secs, 30);
    assert_eq!(env.period(P).unwrap().owned_secs, 30);
    assert_code(&env.claim("carol", P, I), err(E::PeriodNotCovered));
    // Long gap: only max_gap_secs credited.
    assert_ok(&cp(&mut env, PRICE, tt(P, 3590)));
    assert_eq!(env.slot(P, I).unwrap().secs, 90);
    // Crossing the boundary: 10 s to P, 20 s to P+1 (unowned there).
    assert_ok(&cp(&mut env, PRICE, tt(P, 3620)));
    assert_eq!(env.slot(P, I).unwrap().secs, 100);
    let pe = env.period(P).unwrap();
    assert_eq!((pe.owned_secs, pe.unowned_secs), (100, 0));
    let pe1 = env.period(P + 1).unwrap();
    assert_eq!((pe1.owned_secs, pe1.unowned_secs), (0, 20));
    env.check_invariants();

    // Claims (allowed while paused).
    assert_ok(&env.set_paused("admin", true));
    assert_code(&env.claim("bob", P, I), err(E::NotWinner));
    let before = env.wallet("carol");
    assert_ok(&env.claim("carol", P, I));
    // sumTop = 2_871_000 + 1_000_000; take 10%; pool = 3_483_900; rent = floor(pool*100/3600).
    let pool = 3_871_000 - 387_100;
    let rent = pool * 100 / 3600;
    assert_eq!(env.wallet("carol") - before, rent);
    let pe = env.period(P).unwrap();
    assert!(pe.settled);
    assert_eq!((pe.pool, pe.entitlement, pe.claimed_total, pe.claimed_count), (pool, rent, rent, 1));
    let cfg = env.config();
    assert_eq!(cfg.ledger.treasury, 143_550 + 387_100);
    assert_eq!(cfg.ledger.event_pool, pool - rent);
    assert_code(&env.claim("carol", P, I), err(E::AlreadyClaimed));
    // Alice's slot had no time: claim pays 0 but marks it claimed.
    assert_ok(&env.claim("alice", P, I + 1));
    assert!(env.slot(P, I + 1).unwrap().claimed);
    assert_ok(&env.withdraw_refund("bob"));
    assert_ok(&env.set_paused("admin", false));
    env.check_invariants();

    // Sweep.
    assert_ok(&env.sweep(P));
    assert!(env.period(P).unwrap().swept);
    assert_code(&env.sweep(P), err(E::AlreadySwept));

    // Treasury.
    let treasury = env.config().ledger.treasury;
    assert_code(&env.withdraw_treasury("bob", 1), err(E::Unauthorized));
    assert_code(&env.withdraw_treasury("admin", treasury + 1), err(E::InsufficientTreasury));
    assert_ok(&env.withdraw_treasury("admin", treasury));
    assert_eq!(env.wallet("admin"), treasury);
    assert_eq!(env.config().ledger.treasury, 0);
    env.check_invariants();

    println!("compute units (max per instruction):");
    for (name, cu) in &env.cu {
        println!("  {name:<26} {cu}");
    }
}

#[test]
fn initialize_checks() {
    let mut env = Env::new();
    env.set_now(PARAMS.genesis);
    // Only the upgrade authority may initialize.
    assert_code(&env.initialize("mallory", 4000), err(E::Unauthorized));
    assert_code(&env.initialize("admin", 9216), err(E::InvalidBand));
    // Wrong mint decimals.
    let bad_mint = {
        let m = env.mint;
        let mut acc = env.svm.get_account(&m).unwrap();
        acc.data[44] = 9; // Mint.decimals
        let addr = solana_keypair::Keypair::new().pubkey();
        env.svm.set_account(addr, acc).unwrap();
        addr
    };
    let ix = env.ix_initialize("admin", 4000, bad_mint);
    let admin = env.user("admin").insecure_clone();
    assert_code(&env.send("admin_initialize", ix, &[&admin]), anchor_err(AE::ConstraintMintDecimals));
    // Pre-funded config PDA still initializes.
    env.prefund(config_pda(), 1_000);
    assert_ok(&env.initialize("admin", 4000));
    assert_code(&env.initialize("admin", 4000), err(E::AlreadyInitialized));
    let cfg = env.config();
    assert_eq!(cfg.params, PARAMS);
    assert_eq!(cfg.rulebook_version, "1.0.0");
    assert_eq!(cfg.ath_band, 4000);
    assert_eq!(cfg.usdc_mint, env.mint);
    assert_eq!(cfg.oracle_feed, priceland::constants::ORACLE_FEED);
    assert_eq!(cfg.escrow, escrow_pda());
    assert!(cfg.last_obs.is_none() && !cfg.paused);
}

#[test]
fn register_and_open_period_checks() {
    let mut env = Env::new();
    env.setup(4000, &[]);
    // Pre-funded Player PDA.
    let k = env.key("alice");
    env.prefund(player_pda(&k), 5_000);
    assert_ok(&env.register("alice"));
    assert_code(&env.register("alice"), err(E::AlreadyRegistered));

    env.set_now(tt(P, -24 * 3600 - 1));
    assert_code(&env.open_period(P), err(E::OutsideOpenWindow));
    env.set_now(tt(P, 3600));
    assert_code(&env.open_period(P), err(E::OutsideOpenWindow));
    env.set_now(tt(P, 3599));
    env.prefund(period_pda(P), 5_000);
    assert_ok(&env.open_period(P));
    assert_code(&env.open_period(P), err(E::PeriodAlreadyOpen));
}

#[test]
fn bid_check_order() {
    let mut env = ready();
    env.fund("dave", 10 * USDC); // funded, not registered
    env.set_now(tt(P, -5000));
    assert_code(&env.bid("dave", P, I, 2 * USDC), err(E::NotRegistered));
    assert_code(&env.bid("alice", P, 9216, 2 * USDC), err(E::InvalidBand));
    assert_code(&env.bid("alice", P + 2, I, 2 * USDC), err(E::PeriodNotOpen));
    assert_code(&env.bid("alice", P, I, 101 * USDC), err(E::InsufficientFunds));
    // Too early: clock before the open window of an already open period.
    env.set_now(tt(P + 1, -24 * 3600 - 1));
    assert_code(&env.bid("alice", P + 1, I, 2 * USDC), err(E::OutsideOpenWindow));
    // Paused comes first.
    env.set_now(tt(P, -5000));
    assert_ok(&env.set_paused("admin", true));
    assert_code(&env.bid("dave", P, 9216, 2 * USDC), err(E::Paused));
    assert_code(&env.set_paused("alice", false), err(E::Unauthorized));
    assert_ok(&env.set_paused("admin", false));
    // Pre-funded slot PDA: the first bid still creates it.
    env.prefund(slot_pda(P, I), 7_000);
    assert_ok(&env.bid("alice", P, I, 2 * USDC));
    assert_eq!(env.slot(P, I).unwrap().rent_payer, env.key("alice"));
    env.check_invariants();
}

#[test]
fn raise_uses_bidders_and_distance() {
    let mut env = ready();
    env.set_now(tt(P - 1, 0));
    assert_ok(&env.checkpoint(PRICE, u32t(tt(P - 1, 0)))); // lastObs.band = I
    env.set_now(tt(P, -5000));
    assert_ok(&env.bid("alice", P, I + 5, 2 * USDC));
    // 1 bidder, d = 5 -> 1000 - 0 - 250 = 750 bps.
    assert_code(&env.bid("bob", P, I + 5, 2_149_999), err(E::BidTooLow));
    assert_ok(&env.bid("bob", P, I + 5, 2_150_000));
    // 2 bidders -> 625 bps.
    assert_code(&env.bid("carol", P, I + 5, 2_284_374), err(E::BidTooLow));
    assert_ok(&env.bid("carol", P, I + 5, 2_284_375));
    // 3 bidders -> 500 bps (spec example).
    assert_code(&env.bid("alice", P, I + 5, 2_398_593), err(E::BidTooLow));
    assert_ok(&env.bid("alice", P, I + 5, 2_398_594));
    assert_eq!(env.slot(P, I + 5).unwrap().bidder_count, 3);
}

#[test]
fn lock_checks() {
    let mut env = ready();
    env.set_now(tt(P, -300));
    assert_code(&env.lock("alice", P, I, 10 * USDC), err(E::NoTopBid));
    assert_ok(&env.bid("alice", P, I, 2 * USDC));
    // The top bidder may lock their own slot; their old bid becomes a refund.
    assert_ok(&env.lock("alice", P, I, 10 * USDC));
    assert_eq!(env.player("alice").unwrap().refund_amount, 2 * USDC);
    assert_eq!(env.slot(P, I).unwrap().top_bid, 2_400_000);
    assert_eq!(env.config().ledger.treasury, 120_000);
    // Insufficient funds.
    env.set_now(tt(P, -200));
    assert_ok(&env.bid("bob", P, I + 1, 90 * USDC));
    assert_code(&env.lock("carol", P, I + 1, 1_000 * USDC), err(E::InsufficientFunds));
    env.check_invariants();
}

#[test]
fn paused_blocks_bids_locks_checkpoints_only() {
    let mut env = ready();
    env.set_now(tt(P, -300));
    assert_ok(&env.bid("alice", P, I, 2 * USDC));
    assert_ok(&env.bid("bob", P, I, 3 * USDC));
    assert_ok(&env.set_paused("admin", true));
    assert_code(&env.bid("carol", P, I, 5 * USDC), err(E::Paused));
    assert_code(&env.lock("carol", P, I, 10 * USDC), err(E::Paused));
    env.set_now(tt(P, 0));
    assert_code(&env.checkpoint(PRICE, u32t(tt(P, 0))), err(E::Paused));
    assert_ok(&env.withdraw_refund("alice"));
    assert_ok(&env.set_paused("admin", false));
    assert_ok(&env.checkpoint(PRICE, u32t(tt(P, 0))));
}

#[test]
fn oracle_negatives() {
    let mut env = ready();
    let now = tt(P, 0);
    env.set_now(now);

    // A fake oracle account (right owner and layout, wrong address).
    let fake = solana_keypair::Keypair::new().pubkey();
    let data = env.feed_data(PRICE, u32t(now));
    env.write_account(fake, priceland::constants::CHAINLINK_STORE_PROGRAM_ID, data);
    let mut ix = env.ix_checkpoint(vec![]);
    ix.accounts[1] = AccountMeta::new_readonly(fake, false);
    assert_code(&env.send("x", ix, &[]), err(E::OracleWrongAccount));

    // The feed address owned by another program.
    let data = env.feed_data(PRICE, u32t(now));
    env.write_account(priceland::constants::ORACLE_FEED, anchor_spl::token::ID, data);
    let ix = env.ix_checkpoint(vec![]);
    assert_code(&env.send("x", ix, &[]), err(E::OracleWrongOwner));

    // Bad layout.
    let mut data = env.feed_data(PRICE, u32t(now));
    data[0] ^= 1;
    env.write_account(priceland::constants::ORACLE_FEED, priceland::constants::CHAINLINK_STORE_PROGRAM_ID, data);
    let ix = env.ix_checkpoint(vec![]);
    assert_code(&env.send("x", ix, &[]), err(E::OracleWrongAccount));

    // Decimals != 8.
    let mut data = env.feed_data(PRICE, u32t(now));
    data[priceland::oracle::DECIMALS_OFFSET] = 9;
    env.write_account(priceland::constants::ORACLE_FEED, priceland::constants::CHAINLINK_STORE_PROGRAM_ID, data);
    let ix = env.ix_checkpoint(vec![]);
    assert_code(&env.send("x", ix, &[]), err(E::OracleBadDecimals));

    // Answer <= 0.
    assert_code(&env.checkpoint(0, u32t(now)), err(E::OracleBadAnswer));
    assert_code(&env.checkpoint(-5, u32t(now)), err(E::OracleBadAnswer));
    // Stale and future rounds.
    assert_code(&env.checkpoint(PRICE, u32t(now - 31)), err(E::OracleStale));
    assert_code(&env.checkpoint(PRICE, u32t(now + 1)), err(E::OracleStale));
    assert_ok(&env.checkpoint(PRICE, u32t(now - 30)));
    // Old round.
    assert_code(&env.checkpoint(PRICE, u32t(now - 30)), err(E::OracleNotNewer));
    assert_code(&env.checkpoint(PRICE, u32t(now - 31)), err(E::OracleStale));
    // Out of band range.
    assert_code(&env.checkpoint(99_999_999_999, u32t(now)), err(E::PriceOutOfRange));
    assert_code(&env.checkpoint(1_001_055_254_110_890, u32t(now)), err(E::PriceOutOfRange));
    assert_ok(&env.checkpoint(100_000_000_000, u32t(now)));
    assert_eq!(env.config().last_obs.unwrap().band, 0);
    // ath never decreases.
    assert_eq!(env.config().ath_band, I);
}

#[test]
fn checkpoint_remaining_account_validation() {
    let mut env = ready();
    env.set_now(tt(P, -300));
    assert_ok(&env.bid("alice", P, I, 2 * USDC));
    assert_ok(&cp(&mut env, PRICE, tt(P, 10)));

    // A slot from another period in place of slot(P, I).
    env.set_now(tt(P, 20));
    env.write_feed(PRICE, u32t(tt(P, 20)));
    let mut rem = env.checkpoint_accounts();
    rem[1] = AccountMeta::new(slot_pda(P + 5, I), false);
    let ix = env.ix_checkpoint(rem);
    assert_code(&env.send("x", ix, &[]), anchor_err(AE::ConstraintSeeds));
    // A slot of another band.
    let mut rem = env.checkpoint_accounts();
    rem[1] = AccountMeta::new(slot_pda(P, I + 1), false);
    let ix = env.ix_checkpoint(rem);
    assert_code(&env.send("x", ix, &[]), anchor_err(AE::ConstraintSeeds));
    // A random empty account posing as an unopened period.
    let mut rem = env.checkpoint_accounts();
    rem[0] = AccountMeta::new(solana_keypair::Keypair::new().pubkey(), false);
    let ix = env.ix_checkpoint(rem);
    assert_code(&env.send("x", ix, &[]), anchor_err(AE::ConstraintSeeds));
    // Missing accounts.
    let ix = env.ix_checkpoint(vec![]);
    assert_code(&env.send("x", ix, &[]), anchor_err(AE::AccountNotEnoughKeys));
    let rem = env.checkpoint_accounts();
    let ix = env.ix_checkpoint(rem[..3].to_vec());
    assert_code(&env.send("x", ix, &[]), anchor_err(AE::AccountNotEnoughKeys));
    // One pair is enough when the interval stays inside P.
    let rem = env.checkpoint_accounts();
    let ix = env.ix_checkpoint(rem[..2].to_vec());
    assert_ok(&env.send("public_checkpoint", ix, &[]));
    assert_eq!(env.slot(P, I).unwrap().secs, 10);
    // Readonly existing slot cannot be credited.
    env.set_now(tt(P, 30));
    env.write_feed(PRICE, u32t(tt(P, 30)));
    let mut rem = env.checkpoint_accounts();
    rem[1].is_writable = false;
    let ix = env.ix_checkpoint(rem);
    assert_code(&env.send("x", ix, &[]), anchor_err(AE::AccountNotMutable));
}

#[test]
fn claim_and_sweep_checks() {
    let mut env = ready();
    env.set_now(tt(P, -300));
    assert_code(&env.claim("alice", P, I), err(E::NoTopBid));
    assert_code(&env.claim("alice", P + 3, I), err(E::PeriodNotOpen));
    assert_code(&env.sweep(P + 3), err(E::PeriodNotOpen));
    assert_ok(&env.bid("alice", P, I, 2 * USDC));
    assert_ok(&env.bid("bob", P, I + 1, 2 * USDC));
    assert_code(&env.sweep(P), err(E::PeriodNotCovered));
    assert_ok(&cp(&mut env, PRICE, tt(P, 3590)));
    assert_ok(&cp(&mut env, PRICE, tt(P, 3600)));
    assert_ok(&env.claim("alice", P, I));
    assert_code(&env.sweep(P), err(E::SweepNotAllowed));
    assert_ok(&env.claim("bob", P, I + 1));
    assert_ok(&env.sweep(P));
    let pe = env.period(P).unwrap();
    let cfg = env.config();
    // Everything that is not paid to owners ends in the event pool or treasury.
    assert_eq!(cfg.ledger.treasury + cfg.ledger.event_pool + pe.claimed_total, 4 * USDC);
    // Empty period: settles and sweeps with nothing in it.
    assert_code(&env.sweep(P + 1), err(E::PeriodNotCovered));
    assert_ok(&cp(&mut env, PRICE, tt(P + 1, 3600)));
    assert_eq!(env.period(P + 1).unwrap().unowned_secs, 60);
    assert_ok(&env.sweep(P + 1));
    env.check_invariants();
}

#[test]
fn wrong_mint_rejected() {
    let mut env = ready();
    env.set_now(tt(P, -300));
    let other_mint = solana_keypair::Keypair::new().pubkey();
    let alice = env.key("alice");
    let bad = env.new_token_account(&alice, &other_mint, 100 * USDC);
    let mut ix = env.ix_bid("alice", P, I, 2 * USDC);
    let pos = ix.accounts.iter().position(|m| m.pubkey == env.tokens["alice"]).unwrap();
    ix.accounts[pos].pubkey = bad;
    let kp = env.user("alice").insecure_clone();
    assert_code(&env.send("x", ix, &[&kp]), anchor_err(AE::ConstraintTokenMint));
    // Wrong mint account in place of the pinned one.
    let mut ix = env.ix_bid("alice", P, I, 2 * USDC);
    let pos = ix.accounts.iter().position(|m| m.pubkey == env.mint).unwrap();
    ix.accounts[pos].pubkey = other_mint;
    assert!(env.send("x", ix, &[&kp]).is_err());
}

/// Security doc 3.1/3.8: a duplicate mutable account is rejected by every instruction that
/// takes two mutable token accounts.
#[test]
fn duplicate_accounts_rejected() {
    let mut env = ready();
    env.set_now(tt(P, -300));
    assert_ok(&env.bid("alice", P, I, 2 * USDC));
    let escrow = escrow_pda();
    let dup = anchor_err(AE::ConstraintDuplicateMutableAccount);

    let swap = |ix: &mut anchor_lang::solana_program::instruction::Instruction, from: Pubkey, to: Pubkey| {
        let pos = ix.accounts.iter().position(|m| m.pubkey == from).unwrap();
        ix.accounts[pos].pubkey = to;
    };
    let bob_token = env.token("bob");
    let bob = env.user("bob").insecure_clone();
    let mut ix = env.ix_bid("bob", P, I, 3 * USDC);
    swap(&mut ix, bob_token, escrow);
    assert_code(&env.send("x", ix, &[&bob]), dup);

    let mut ix = env.ix_lock("bob", P, I, 10 * USDC);
    swap(&mut ix, bob_token, escrow);
    assert_code(&env.send("x", ix, &[&bob]), dup);

    let mut ix = env.ix_claim("alice", P, I);
    let alice_token = env.token("alice");
    swap(&mut ix, alice_token, escrow);
    let alice = env.user("alice").insecure_clone();
    assert_code(&env.send("x", ix, &[&alice]), dup);

    let mut ix = env.ix_withdraw_refund("alice");
    swap(&mut ix, alice_token, escrow);
    assert_code(&env.send("x", ix, &[&alice]), dup);

    let admin_token = env.token("admin");
    let admin = env.user("admin").insecure_clone();
    let mut ix = env.ix_withdraw_treasury("admin", 0);
    swap(&mut ix, admin_token, escrow);
    assert_code(&env.send("x", ix, &[&admin]), dup);

    // Passing the bidder's own Player as the previous bidder's Player.
    let mut ix = env.ix_bid("bob", P, I, 3 * USDC);
    let bob_key = env.key("bob");
    let alice_key = env.key("alice");
    swap(&mut ix, player_pda(&alice_key), player_pda(&bob_key));
    assert_code(&env.send("x", ix, &[&bob]), anchor_err(AE::ConstraintSeeds));
    // Omitting it.
    let mut ix = env.ix_bid("bob", P, I, 3 * USDC);
    swap(&mut ix, player_pda(&alice_key), PROGRAM_ID);
    assert_code(&env.send("x", ix, &[&bob]), anchor_err(AE::AccountNotEnoughKeys));
    assert_ok(&env.bid("bob", P, I, 3 * USDC));
}

/// Compute units of `public_checkpoint` across the band range, crediting owned slots.
#[test]
fn checkpoint_compute_units() {
    let mut env = ready();
    let prices = [100_000_000_000i128, PRICE, 359_359_088_571_874, 1_001_055_254_110_889];
    env.set_now(tt(P, -100));
    for price in prices {
        let band = priceland::bands::band(u64::try_from(price).unwrap()).unwrap();
        assert_ok(&env.bid("alice", P, band, 2 * USDC));
        assert_ok(&env.bid("bob", P + 1, band, 2 * USDC));
    }
    let mut time = tt(P, 3000);
    let mut worst = 0u64;
    for price in prices {
        let band = priceland::bands::band(u64::try_from(price).unwrap()).unwrap();
        assert_ok(&cp(&mut env, price, time));
        time += 30;
        let secs = env.slot(P, band).unwrap().secs;
        assert_ok(&cp(&mut env, price, time));
        assert_eq!(env.slot(P, band).unwrap().secs, secs + 30);
        time += 30;
        worst = worst.max(env.cu["public_checkpoint"]);
    }
    // Crossing the period boundary with both slots owned (4 remaining accounts written).
    let last = prices[3];
    let band = priceland::bands::band(u64::try_from(last).unwrap()).unwrap();
    assert_ok(&cp(&mut env, last, tt(P, 3590)));
    assert_ok(&cp(&mut env, last, tt(P, 3620)));
    assert_eq!(env.slot(P + 1, band).unwrap().secs, 20);
    worst = worst.max(env.cu["public_checkpoint"]);
    println!("public_checkpoint worst case: {worst} CU");
    assert!(worst < 200_000);
    env.check_invariants();
}
