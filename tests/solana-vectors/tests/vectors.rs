//! Replays `rulebook/vectors/core/*.json` (and `gen/*.json` if present) against the program.
//!
//! Format: `rulebook/vectors/README.md`. Each step sets the clock to `now` (including the one
//! deliberate rewind in vector 014), runs `action`, and checks `expect`:
//! - `ok: false`: the exact error from `errors.json`, and no state change at all;
//! - `ok: true`: every `state` path equals its value, and every listed event matches a distinct
//!   emitted event (same `type`, listed fields equal; unordered, extras allowed).
//! `notes`, `description` and `covers` are ignored. CONTRACT invariants 1-3 and 5 are checked
//! after every step.
//!
//! Every vector and every step runs even after a failure; the test fails at the end with the
//! full list of failing vectors and steps.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anchor_lang::prelude::Pubkey;
use anchor_lang::{AnchorDeserialize, Discriminator};
use serde_json::{json, Value};
use solana_vectors::*;

use priceland::events::*;

fn num(v: &Value) -> i128 {
    match v {
        Value::String(s) => s.parse().unwrap_or_else(|_| panic!("not a number: {s}")),
        Value::Number(n) => i128::from(n.as_i64().unwrap_or_else(|| panic!("not an integer: {n}"))),
        _ => panic!("not a number: {v}"),
    }
}
fn u64v(v: &Value) -> u64 {
    u64::try_from(num(v)).unwrap()
}
fn u32v(v: &Value) -> u32 {
    u32::try_from(num(v)).unwrap()
}
fn u16v(v: &Value) -> u16 {
    u16::try_from(num(v)).unwrap()
}

fn slot_of(a: &Value) -> (u32, u16) {
    if let Some(s) = a.get("slot") {
        let s = s.as_array().unwrap();
        (u32v(&s[0]), u16v(&s[1]))
    } else {
        (u32v(&a["p"]), u16v(&a["i"]))
    }
}

fn user_of(a: &Value) -> String {
    a["user"]
        .as_str()
        .or_else(|| a["admin"].as_str())
        .unwrap_or("admin")
        .to_string()
}

/// Runs one action. `None` for harness-only actions (`Fund`), which cannot fail.
fn apply(env: &mut Env, a: &Value) -> Option<TxResult> {
    let ty = a["type"].as_str().unwrap();
    match ty {
        "Initialize" => {
            if let Some(name) = a.get("params").and_then(Value::as_str) {
                assert_eq!(name, "solana-devnet", "only solana-devnet params are compiled in");
            }
            let seed = a.get("athBandSeed").map_or(0, u16v);
            Some(env.initialize(&user_of(a), seed))
        }
        "Fund" => {
            let user = user_of(a);
            env.fund(&user, u64v(&a["amount"]));
            None
        }
        "Register" => Some(env.register(&user_of(a))),
        "OpenPeriod" => Some(env.open_period(u32v(&a["p"]))),
        "Bid" => {
            let (p, i) = slot_of(a);
            Some(env.bid(&user_of(a), p, i, u64v(&a["amount"])))
        }
        "Lock" => {
            let (p, i) = slot_of(a);
            Some(env.lock(&user_of(a), p, i, u64v(&a["maxCost"])))
        }
        "Checkpoint" => {
            let obs = &a["obs"];
            let time = u32::try_from(num(&obs["time"])).expect("obs.time must fit the feed's u32");
            Some(env.checkpoint(num(&obs["price"]), time))
        }
        "ClaimRent" => {
            let (p, i) = slot_of(a);
            Some(env.claim(&user_of(a), p, i))
        }
        "WithdrawRefund" => Some(env.withdraw_refund(&user_of(a))),
        "Sweep" => Some(env.sweep(u32v(&a["p"]))),
        "WithdrawTreasury" => Some(env.withdraw_treasury(&user_of(a), u64v(&a["amount"]))),
        "SetPaused" => Some(env.set_paused(&user_of(a), a["paused"].as_bool().unwrap())),
        other => panic!("unknown action type {other}"),
    }
}

fn parse_index(key: &str, prefix: &str) -> Option<(String, String)> {
    let rest = key.strip_prefix(prefix)?;
    let close = rest.find(']')?;
    let inside = rest[..close].to_string();
    let field = rest[close + 1..].trim_start_matches('.').to_string();
    Some((inside, field))
}

fn name_value(env: &Env, k: &Pubkey) -> Value {
    match env.name_of(k) {
        Some(n) => Value::String(n),
        None => Value::String(k.to_string()),
    }
}

fn s<T: ToString>(x: T) -> Value {
    Value::String(x.to_string())
}

/// Reads one state path (README "State paths") as a JSON value.
fn read_key(env: &mut Env, key: &str) -> Result<Value, String> {
    let cfg = env
        .read::<priceland::state::Config>(&config_pda())
        .ok_or("config not initialized")?;
    let v = match key {
        "config.ledger.treasury" | "ledger.treasury" => s(cfg.ledger.treasury),
        "config.ledger.eventPool" | "ledger.eventPool" => s(cfg.ledger.event_pool),
        "config.athBand" => s(cfg.ath_band),
        "config.paused" => Value::Bool(cfg.paused),
        "config.lastObs" => match cfg.last_obs {
            None => Value::Null,
            Some(o) => json!({ "time": s(o.time), "price": s(o.price), "band": s(o.band) }),
        },
        "config.lastObs.band" => s(cfg.last_obs.ok_or("lastObs is null")?.band),
        "config.lastObs.time" => s(cfg.last_obs.ok_or("lastObs is null")?.time),
        "config.lastObs.price" => s(cfg.last_obs.ok_or("lastObs is null")?.price),
        "escrow" => s(env.escrow()),
        _ => return read_indexed(env, key),
    };
    Ok(v)
}

fn read_indexed(env: &mut Env, key: &str) -> Result<Value, String> {
    if let Some((idx, field)) = parse_index(key, "period[") {
        let p: u32 = idx.trim().parse().map_err(|_| format!("bad key {key}"))?;
        let pe = env.period(p).ok_or(format!("period {p} does not exist"))?;
        return Ok(match field.as_str() {
            "sumTop" => s(pe.sum_top),
            "ownedSecs" => s(pe.owned_secs),
            "unownedSecs" => s(pe.unowned_secs),
            "bidSlotCount" => s(pe.bid_slot_count),
            "claimedCount" => s(pe.claimed_count),
            "claimedTotal" => s(pe.claimed_total),
            "settled" => Value::Bool(pe.settled),
            "pool" => s(pe.pool),
            "entitlement" => s(pe.entitlement),
            "swept" => Value::Bool(pe.swept),
            _ => return Err(format!("unknown state path {key}")),
        });
    }
    if let Some((idx, field)) = parse_index(key, "slot[") {
        let mut parts = idx.split(',');
        let p: u32 = parts.next().unwrap_or("").trim().parse().map_err(|_| format!("bad key {key}"))?;
        let i: u16 = parts.next().unwrap_or("").trim().parse().map_err(|_| format!("bad key {key}"))?;
        let Some(sl) = env.slot(p, i) else {
            // A slot without any bid does not exist on chain; report the engine's empty slot.
            return Ok(match field.as_str() {
                "topBidder" => Value::Null,
                "topBid" | "secs" | "bidderCount" => s(0),
                "locked" | "claimed" => Value::Bool(false),
                _ => return Err(format!("unknown state path {key}")),
            });
        };
        return Ok(match field.as_str() {
            "topBidder" => name_value(env, &sl.top_bidder),
            "topBid" => s(sl.top_bid),
            "bidderCount" => s(sl.bidder_count),
            "locked" => Value::Bool(sl.locked),
            "secs" => s(sl.secs),
            "claimed" => Value::Bool(sl.claimed),
            _ => return Err(format!("unknown state path {key}")),
        });
    }
    if let Some((name, field)) = parse_index(key, "player[") {
        let pl = env.player(&name);
        return match (field.as_str(), pl) {
            ("refundAmount", Some(pl)) => Ok(s(pl.refund_amount)),
            ("refundAmount", None) => Err(format!("player {name} does not exist")),
            _ => Err(format!("unknown state path {key}")),
        };
    }
    if let Some((name, field)) = parse_index(key, "wallet[") {
        if !field.is_empty() {
            return Err(format!("unknown state path {key}"));
        }
        return Ok(s(env.wallet(&name)));
    }
    Err(format!("unknown state path {key}"))
}

/// Decodes the `emit_cpi!` events of a successful transaction into the vectors' JSON shape.
fn decode_events(env: &Env, meta: &litesvm::types::TransactionMetadata) -> Vec<Value> {
    let tag = anchor_lang::event::EVENT_IX_TAG_LE;
    let mut out = vec![];
    for inner in meta.inner_instructions.iter().flatten() {
        let data = &inner.instruction.data;
        if data.len() < 16 || data[..8] != *tag {
            continue;
        }
        let (disc, mut body) = (&data[8..16], &data[16..]);
        let user = |k: &Pubkey| name_value(env, k);
        macro_rules! ev {
            ($t:ty) => {
                if disc == <$t>::DISCRIMINATOR {
                    Some(<$t>::deserialize(&mut body).unwrap())
                } else {
                    None
                }
            };
        }
        if let Some(e) = ev!(BidPlaced) {
            out.push(json!({ "type": "BidPlaced", "user": user(&e.user), "p": s(e.p), "i": s(e.i),
                "amount": s(e.amount), "refunded": e.refunded.map_or(Value::Null, |k| user(&k)),
                "refundAmount": s(e.refund_amount) }));
        } else if let Some(e) = ev!(Locked) {
            out.push(json!({ "type": "Locked", "user": user(&e.user), "p": s(e.p), "i": s(e.i),
                "lockBid": s(e.lock_bid), "fee": s(e.fee) }));
        } else if let Some(e) = ev!(Checkpointed) {
            out.push(json!({ "type": "Checkpointed", "price": s(e.price), "time": s(e.time),
                "band": s(e.band), "credited": s(e.credited) }));
        } else if let Some(e) = ev!(BandsUnlocked) {
            out.push(json!({ "type": "BandsUnlocked", "fromBand": s(e.from_band), "toBand": s(e.to_band) }));
        } else if let Some(e) = ev!(PeriodSettled) {
            out.push(json!({ "type": "PeriodSettled", "p": s(e.p), "take": s(e.take), "pool": s(e.pool),
                "entitlement": s(e.entitlement), "eventShare": s(e.event_share) }));
        } else if let Some(e) = ev!(RentClaimed) {
            out.push(json!({ "type": "RentClaimed", "user": user(&e.user), "p": s(e.p), "i": s(e.i),
                "amount": s(e.amount) }));
        } else if let Some(e) = ev!(RefundWithdrawn) {
            out.push(json!({ "type": "RefundWithdrawn", "user": user(&e.user), "amount": s(e.amount) }));
        } else if let Some(e) = ev!(PeriodSwept) {
            out.push(json!({ "type": "PeriodSwept", "p": s(e.p), "amount": s(e.amount) }));
        } else if let Some(e) = ev!(TreasuryWithdrawn) {
            out.push(json!({ "type": "TreasuryWithdrawn", "amount": s(e.amount) }));
        } else if let Some(e) = ev!(PausedSet) {
            out.push(json!({ "type": "PausedSet", "paused": e.paused }));
        }
    }
    out
}

/// Every expected event must match a distinct emitted one (unordered subset).
fn match_events(expected: &[Value], emitted: &[Value]) -> Result<(), String> {
    let mut used = vec![false; emitted.len()];
    for want in expected {
        let want = want.as_object().ok_or("event must be an object")?;
        let found = emitted.iter().enumerate().position(|(n, got)| {
            !used[n] && want.iter().all(|(k, v)| got.get(k) == Some(&norm(v)))
        });
        match found {
            Some(n) => used[n] = true,
            None => return Err(format!("event {} not emitted; emitted {:?}", Value::Object(want.clone()), emitted)),
        }
    }
    Ok(())
}

/// Numbers become decimal strings.
fn norm(v: &Value) -> Value {
    match v {
        Value::Number(n) => Value::String(n.to_string()),
        Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), norm(v))).collect()),
        other => other.clone(),
    }
}

fn expected_code(e: &Value, codes: &BTreeMap<String, u32>) -> Result<u32, String> {
    match e {
        Value::String(name) => codes.get(name).copied().ok_or(format!("unknown error name {name}")),
        Value::Number(n) => Ok(u32::try_from(n.as_u64().unwrap()).unwrap()),
        _ => Err(format!("bad error {e}")),
    }
}

/// Program accounts and token balances, to check a rejected step changed nothing.
fn snapshot(env: &Env) -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<(String, Vec<u8>)> = env
        .svm
        .get_program_accounts(&PROGRAM_ID)
        .into_iter()
        .map(|(k, a)| (k.to_string(), a.data))
        .collect();
    for (name, t) in &env.tokens {
        out.push((format!("wallet[{name}]"), env.token_balance(t).to_le_bytes().to_vec()));
    }
    out.push(("escrow".into(), env.svm.get_account(&escrow_pda()).map(|a| a.data).unwrap_or_default()));
    out.sort();
    out
}

fn describe_result(r: &TxResult) -> String {
    match r {
        Ok(_) => "ok".into(),
        Err(f) => {
            let codes = rulebook_errors();
            match custom_code(r) {
                Some(c) => codes
                    .iter()
                    .find(|(_, v)| **v == c)
                    .map_or(format!("custom error {c}"), |(n, _)| n.clone()),
                None => format!("{:?}", f.err),
            }
        }
    }
}

/// Runs one vector; returns one message per failing step.
fn run_vector(path: &Path, codes: &BTreeMap<String, u32>) -> Vec<String> {
    let mut failures = vec![];
    let text = std::fs::read_to_string(path).unwrap();
    let v: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => return vec![format!("parse error: {e}")],
    };
    if let Some(p) = v.get("params").and_then(Value::as_str) {
        if p != "solana-devnet" {
            return vec![format!("params {p}: only solana-devnet is compiled in")];
        }
    }
    if v.get("paramOverrides").is_some() {
        return vec!["paramOverrides are not supported: params are compile-time constants".into()];
    }
    let Some(steps) = v["steps"].as_array() else {
        return vec!["no steps".into()];
    };

    let mut env = Env::new();
    let starts_with_init = steps.first().is_some_and(|s| s["action"]["type"] == "Initialize");
    if !starts_with_init {
        env.set_now(steps.first().map_or(PARAMS.genesis, |s| i64::try_from(num(&s["now"])).unwrap()));
        let seed = v.get("athBandSeed").map_or(0, u16v);
        assert_ok(&env.initialize("admin", seed));
    }

    let mut ath = 0u16;
    for (n, step) in steps.iter().enumerate() {
        let action = &step["action"];
        let label = format!("step {n} {}", action["type"].as_str().unwrap_or("?"));
        let now = i64::try_from(num(&step["now"])).unwrap();
        env.set_now(now);
        // Create the acting user's keypair and wallet before the snapshot, so harness setup is
        // never counted as a state change.
        if action.get("user").is_some() || action.get("admin").is_some() {
            env.user(&user_of(action));
        }
        let before = snapshot(&env);
        let result = apply(&mut env, action);
        let expect = &step["expect"];
        let ok = expect["ok"].as_bool().unwrap_or(true);
        match (ok, &result) {
            (true, Some(Err(_))) => {
                failures.push(format!("{label}: expected ok, got {}", describe_result(result.as_ref().unwrap())));
                continue;
            }
            (false, None) => {
                failures.push(format!("{label}: harness action cannot fail"));
                continue;
            }
            (false, Some(r)) => {
                match expected_code(&expect["error"], codes) {
                    Ok(code) if custom_code(r) == Some(code) => {}
                    Ok(_) => failures.push(format!(
                        "{label}: expected {}, got {}",
                        expect["error"],
                        describe_result(r)
                    )),
                    Err(e) => failures.push(format!("{label}: {e}")),
                }
                if before != snapshot(&env) {
                    failures.push(format!("{label}: a rejected step changed state"));
                }
            }
            (true, _) => {
                if let (Some(Ok(meta)), Some(events)) = (&result, expect.get("events").and_then(Value::as_array)) {
                    let emitted = decode_events(&env, meta);
                    if let Err(e) = match_events(events, &emitted) {
                        failures.push(format!("{label}: {e}"));
                    }
                }
            }
        }
        if let Some(state) = expect.get("state").and_then(Value::as_object) {
            for (key, want) in state {
                match read_key(&mut env, key) {
                    Ok(got) if got == norm(want) => {}
                    Ok(got) => failures.push(format!("{label}: {key} = {got}, expected {want}")),
                    Err(e) => failures.push(format!("{label}: {key}: {e}")),
                }
            }
        }
        let inv = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| env.check_invariants()));
        if inv.is_err() {
            failures.push(format!("{label}: invariant check failed"));
        }
        if let Some(cfg) = env.read::<priceland::state::Config>(&config_pda()) {
            if cfg.ath_band < ath {
                failures.push(format!("{label}: invariant 5 (athBand decreased)"));
            }
            ath = cfg.ath_band;
        }
    }
    failures
}

fn vector_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return vec![];
    };
    let mut files: Vec<_> = rd
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    files
}

fn replay_dir(dir: &Path) {
    let codes = rulebook_errors();
    let files = vector_files(dir);
    let mut report = vec![];
    let mut passed = 0;
    for f in &files {
        let name = f.file_name().unwrap().to_string_lossy().to_string();
        let res = std::panic::catch_unwind(|| run_vector(f, &codes));
        let failures = match res {
            Ok(fs) => fs,
            Err(e) => vec![format!(
                "harness panic: {}",
                e.downcast_ref::<String>().cloned().or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default()
            )],
        };
        if failures.is_empty() {
            passed += 1;
        } else {
            report.push(format!("{name}:\n    {}", failures.join("\n    ")));
        }
    }
    println!("{passed}/{} vector(s) passed in {}", files.len(), dir.display());
    assert!(report.is_empty(), "failing vectors:\n{}", report.join("\n"));
}

#[test]
fn replay_core_vectors() {
    replay_dir(&repo_root().join("rulebook/vectors/core"));
}

#[test]
fn replay_generated_vectors() {
    replay_dir(&repo_root().join("rulebook/vectors/gen"));
}

/// The harness must catch wrong state, wrong events and wrong errors: replay a copy of vector
/// 011 with one expectation of each kind altered.
#[test]
fn replay_detects_mismatches() {
    let codes = rulebook_errors();
    let src = repo_root().join("rulebook/vectors/core/011-outbid-refund-and-withdraw.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&src).unwrap()).unwrap();
    let steps = v["steps"].as_array_mut().unwrap();
    let mut altered = (false, false, false);
    for step in steps.iter_mut() {
        let expect = step["expect"].as_object_mut().unwrap();
        if !altered.0 && expect.get("state").is_some_and(|s| s.get("escrow").is_some()) {
            expect["state"]["escrow"] = json!("1");
            altered.0 = true;
        } else if !altered.1 && expect.get("events").is_some() {
            expect["events"][0]["amount"] = json!("1");
            altered.1 = true;
        } else if !altered.2 && expect.get("error").is_some() {
            expect.insert("error".into(), json!("MathOverflow"));
            altered.2 = true;
        }
    }
    assert!(altered.0 && altered.1 && altered.2, "vector 011 lacks a needed expectation");
    let dir = std::env::temp_dir().join(format!("priceland-vector-selftest-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("011-altered.json");
    std::fs::write(&path, serde_json::to_string(&v).unwrap()).unwrap();
    let failures = run_vector(&path, &codes);
    std::fs::remove_dir_all(&dir).ok();
    assert!(failures.iter().any(|f| f.contains("escrow")), "{failures:?}");
    assert!(failures.iter().any(|f| f.contains("not emitted")), "{failures:?}");
    assert!(failures.iter().any(|f| f.contains("expected \"MathOverflow\"")), "{failures:?}");
    assert_eq!(failures.len(), 3, "{failures:?}");
}
