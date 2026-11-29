//! Replays `rulebook/vectors/core/*.json` (and `gen/*.json` if present) against the program.
//!
//! Vector format: rulebook doc section 3. Each step has `now`, an `action` (CONTRACT action names
//! and `packages/engine/src/types.ts` fields; a slot may be given as `"slot": [p, i]` or as `p`
//! and `i`), and `expect { ok, error?, state? }`. `error` may be a name from
//! `rulebook/errors.json` or its numeric code. `state` is partial; every key must be understood
//! by this harness, or the replay fails loudly so format drift is caught.
//!
//! If a vector does not start with `Initialize`, the harness initializes with
//! `vector.athBandSeed` (default 0) before the first step.

use std::path::Path;

use serde_json::Value;
use solana_vectors::*;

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
    a["user"].as_str().unwrap_or("admin").to_string()
}

/// Runs one action. `Ok(None)` for harness-only actions that cannot fail on-chain.
fn apply(env: &mut Env, a: &Value) -> Option<TxResult> {
    let ty = a["type"].as_str().unwrap();
    match ty {
        "Initialize" => {
            if let Some(params) = a.get("params") {
                if let Some(name) = params.as_str() {
                    assert_eq!(name, "solana-devnet", "only solana-devnet params are compiled in");
                }
            }
            let seed = a.get("athBandSeed").map_or(0, u16v);
            let admin = a.get("admin").and_then(Value::as_str).unwrap_or("admin").to_string();
            Some(env.initialize(&admin, seed))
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

fn opt_name(env: &Env, k: &anchor_lang::prelude::Pubkey) -> Value {
    match env.name_of(k) {
        Some(n) => Value::String(n),
        None => Value::String(k.to_string()),
    }
}

/// Reads one partial-state key as a JSON value (numbers as decimal strings).
fn read_key(env: &mut Env, key: &str) -> Value {
    let s = |x: u64| Value::String(x.to_string());
    let cfg = env.config();
    match key {
        "ledger.treasury" | "config.ledger.treasury" => return s(cfg.ledger.treasury),
        "ledger.eventPool" | "config.ledger.eventPool" => return s(cfg.ledger.event_pool),
        "athBand" | "config.athBand" => return s(u64::from(cfg.ath_band)),
        "paused" | "config.paused" => return Value::Bool(cfg.paused),
        "escrow" => return s(env.escrow()),
        "lastObs" | "config.lastObs" => {
            return match cfg.last_obs {
                None => Value::Null,
                Some(o) => serde_json::json!({
                    "time": o.time.to_string(), "price": o.price.to_string(), "band": o.band.to_string()
                }),
            }
        }
        _ => {}
    }
    for prefix in ["lastObs.", "config.lastObs."] {
        if let Some(f) = key.strip_prefix(prefix) {
            let o = cfg.last_obs.expect("lastObs is null");
            return match f {
                "time" => Value::String(o.time.to_string()),
                "price" => s(o.price),
                "band" => s(u64::from(o.band)),
                _ => panic!("unknown key {key}"),
            };
        }
    }
    if let Some((idx, field)) = parse_index(key, "period[") {
        let p: u32 = idx.trim().parse().unwrap();
        let Some(pe) = env.period(p) else {
            return Value::Null;
        };
        return match field.as_str() {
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
            _ => panic!("unknown key {key}"),
        };
    }
    if let Some((idx, field)) = parse_index(key, "slot[") {
        let mut parts = idx.split(',');
        let p: u32 = parts.next().unwrap().trim().parse().unwrap();
        let i: u16 = parts.next().unwrap().trim().parse().unwrap();
        let Some(sl) = env.slot(p, i) else {
            return match field.as_str() {
                "topBidder" => Value::Null,
                "topBid" | "secs" | "bidderCount" => s(0),
                "locked" | "claimed" => Value::Bool(false),
                "bidders" => Value::Array(vec![]),
                _ => panic!("unknown key {key}"),
            };
        };
        let count = usize::from(sl.bidder_count);
        return match field.as_str() {
            "topBidder" => opt_name(env, &sl.top_bidder),
            "topBid" => s(sl.top_bid),
            "bidderCount" => s(u64::from(sl.bidder_count)),
            "bidders" => Value::Array(sl.bidders[..count].iter().map(|k| opt_name(env, k)).collect()),
            "locked" => Value::Bool(sl.locked),
            "secs" => s(sl.secs),
            "claimed" => Value::Bool(sl.claimed),
            _ => panic!("unknown key {key}"),
        };
    }
    if let Some((name, field)) = parse_index(key, "player[") {
        let pl = env.player(&name);
        return match (field.as_str(), pl) {
            ("refundAmount", Some(pl)) => s(pl.refund_amount),
            ("refundAmount", None) => Value::Null,
            ("", pl) => Value::Bool(pl.is_some()),
            _ => panic!("unknown key {key}"),
        };
    }
    if let Some((name, field)) = parse_index(key, "wallet[") {
        assert!(field.is_empty(), "unknown key {key}");
        return s(env.wallet(&name));
    }
    if let Some(name) = key.strip_prefix("wallets.") {
        return s(env.wallet(name));
    }
    panic!("unknown state key {key}");
}

/// Normalizes expected values: numbers become decimal strings.
fn norm(v: &Value) -> Value {
    match v {
        Value::Number(n) => Value::String(n.to_string()),
        Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), norm(v))).collect()),
        other => other.clone(),
    }
}

fn expected_code(e: &Value, codes: &std::collections::BTreeMap<String, u32>) -> u32 {
    match e {
        Value::String(name) => *codes
            .get(name)
            .unwrap_or_else(|| panic!("unknown error name {name}")),
        Value::Number(n) => u32::try_from(n.as_u64().unwrap()).unwrap(),
        Value::Object(o) => expected_code(o.get("name").or(o.get("code")).unwrap(), codes),
        _ => panic!("bad error {e}"),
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

fn run_vector(path: &Path, codes: &std::collections::BTreeMap<String, u32>) {
    let text = std::fs::read_to_string(path).unwrap();
    let v: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let name = v["name"].as_str().unwrap_or("?");
    let ctx = format!("{} ({name})", path.display());
    if let Some(p) = v.get("params").and_then(Value::as_str) {
        assert_eq!(p, "solana-devnet", "{ctx}: params");
    }
    let steps = v["steps"].as_array().unwrap_or_else(|| panic!("{ctx}: no steps"));

    let mut env = Env::new();
    let starts_with_init = steps
        .first()
        .map(|s| s["action"]["type"] == "Initialize")
        .unwrap_or(false);
    if !starts_with_init {
        env.set_now(steps.first().map_or(PARAMS.genesis, |s| i64::try_from(num(&s["now"])).unwrap()));
        let seed = v.get("athBandSeed").map_or(0, u16v);
        assert_ok(&env.initialize("admin", seed));
    }

    let mut ath = 0u16;
    for (n, step) in steps.iter().enumerate() {
        let now = i64::try_from(num(&step["now"])).unwrap();
        env.set_now(now);
        let before = snapshot(&env);
        let result = apply(&mut env, &step["action"]);
        let expect = &step["expect"];
        let ok = expect["ok"].as_bool().unwrap_or(true);
        let label = format!("{ctx} step {n} {}", step["action"]["type"]);
        match (ok, &result) {
            (true, Some(Err(f))) => panic!("{label}: expected ok, got {:?}\n{}", f.err, f.meta.logs.join("\n")),
            (false, None) => panic!("{label}: harness action cannot fail"),
            (false, Some(r)) => {
                let code = expected_code(&expect["error"], codes);
                assert_eq!(custom_code(r), Some(code), "{label}: error");
                assert_eq!(before, snapshot(&env), "{label}: a rejected step changed state");
            }
            _ => {}
        }
        if let Some(state) = expect.get("state").and_then(Value::as_object) {
            for (key, want) in state {
                let got = read_key(&mut env, key);
                assert_eq!(got, norm(want), "{label}: state {key}");
            }
        }
        env.check_invariants();
        if let Some(cfg) = env.read::<priceland::state::Config>(&config_pda()) {
            assert!(cfg.ath_band >= ath, "{label}: invariant 5");
            ath = cfg.ath_band;
        }
    }
}

fn vector_files(dir: &Path) -> Vec<std::path::PathBuf> {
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

#[test]
fn replay_core_vectors() {
    let codes = rulebook_errors();
    let dir = repo_root().join("rulebook/vectors/core");
    let files = vector_files(&dir);
    for f in &files {
        run_vector(f, &codes);
    }
    println!("replayed {} core vector(s) from {}", files.len(), dir.display());
}

#[test]
fn replay_generated_vectors() {
    let codes = rulebook_errors();
    let dir = repo_root().join("rulebook/vectors/gen");
    let files = vector_files(&dir);
    for f in &files {
        run_vector(f, &codes);
    }
    println!("replayed {} generated vector(s) from {}", files.len(), dir.display());
}

/// Self-test of the replay harness with an inline vector in the rulebook format.
#[test]
fn replay_inline_vector() {
    let codes = rulebook_errors();
    let p = 100u32;
    let tp = t(p);
    let vector = serde_json::json!({
        "name": "inline: bid, outbid, lock, checkpoint, claim",
        "rulebook": "1.0.0",
        "params": "solana-devnet",
        "steps": [
            { "now": (tp - 90_000).to_string(), "action": { "type": "Initialize", "params": "solana-devnet", "athBandSeed": "4000" }, "expect": { "ok": true } },
            { "now": (tp - 90_000).to_string(), "action": { "type": "OpenPeriod", "p": p.to_string() }, "expect": { "ok": false, "error": "OutsideOpenWindow" } },
            { "now": (tp - 3000).to_string(), "action": { "type": "OpenPeriod", "p": p.to_string() }, "expect": { "ok": true } },
            { "now": (tp - 3000).to_string(), "action": { "type": "Fund", "user": "alice", "amount": "50000000" }, "expect": { "ok": true } },
            { "now": (tp - 3000).to_string(), "action": { "type": "Fund", "user": "bob", "amount": "50000000" }, "expect": { "ok": true } },
            { "now": (tp - 3000).to_string(), "action": { "type": "Bid", "user": "alice", "slot": [p, 4210], "amount": "10000000" }, "expect": { "ok": false, "error": "NotRegistered" } },
            { "now": (tp - 3000).to_string(), "action": { "type": "Register", "user": "alice" }, "expect": { "ok": true } },
            { "now": (tp - 3000).to_string(), "action": { "type": "Register", "user": "bob" }, "expect": { "ok": true } },
            { "now": (tp - 3000).to_string(), "action": { "type": "Bid", "user": "alice", "slot": [p, 4210], "amount": "10000000" }, "expect": { "ok": true } },
            { "now": (tp - 10).to_string(), "action": { "type": "Lock", "user": "bob", "slot": [p, 4210], "maxCost": "12600000" },
              "expect": { "ok": true, "state": { "slot[100,4210].topBidder": "bob", "slot[100,4210].topBid": "12000000", "ledger.treasury": "600000", "player[alice].refundAmount": "10000000", "period[100].sumTop": "12000000" } } },
            { "now": (tp + 5).to_string(), "action": { "type": "Checkpoint", "obs": { "price": "6600000000000", "time": (tp + 5).to_string() } },
              "expect": { "ok": true, "state": { "lastObs.band": "4191", "athBand": "4191" } } },
            { "now": (tp + 5).to_string(), "action": { "type": "Checkpoint", "obs": { "price": "6600000000000", "time": (tp + 5).to_string() } },
              "expect": { "ok": false, "error": 6022 } },
            { "now": (tp + 3600).to_string(), "action": { "type": "Checkpoint", "obs": { "price": "6600000000000", "time": (tp + 3600).to_string() } },
              "expect": { "ok": true, "state": { "period[100].unownedSecs": "60", "period[100].ownedSecs": "0" } } },
            { "now": (tp + 3600).to_string(), "action": { "type": "ClaimRent", "user": "bob", "slot": [p, 4210] },
              "expect": { "ok": true, "state": { "period[100].pool": "10800000", "period[100].entitlement": "0", "ledger.eventPool": "10800000", "ledger.treasury": "1800000" } } },
            { "now": (tp + 3600).to_string(), "action": { "type": "Sweep", "p": p.to_string() }, "expect": { "ok": true, "state": { "period[100].swept": true } } },
            { "now": (tp + 3600).to_string(), "action": { "type": "WithdrawRefund", "user": "alice" }, "expect": { "ok": true, "state": { "wallet[alice]": "50000000", "escrow": "12600000" } } },
            { "now": (tp + 3600).to_string(), "action": { "type": "WithdrawTreasury", "user": "bob", "amount": "1" }, "expect": { "ok": false, "error": "Unauthorized" } },
            { "now": (tp + 3600).to_string(), "action": { "type": "WithdrawTreasury", "user": "admin", "amount": "1800000" }, "expect": { "ok": true, "state": { "ledger.treasury": "0", "wallet[admin]": "1800000" } } },
            { "now": (tp + 3600).to_string(), "action": { "type": "SetPaused", "user": "admin", "paused": true }, "expect": { "ok": true, "state": { "paused": true } } }
        ]
    });
    let dir = std::env::temp_dir().join(format!("priceland-inline-vector-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("inline.json");
    std::fs::write(&path, serde_json::to_string_pretty(&vector).unwrap()).unwrap();
    run_vector(&path, &codes);
    std::fs::remove_dir_all(&dir).ok();
}
