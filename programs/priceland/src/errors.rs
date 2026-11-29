use anchor_lang::prelude::*;

/// Rule errors. Names, order and messages mirror `rulebook/errors.json` exactly (codes 6000+).
/// The order is permanent: append only. A test in `tests/solana-vectors` checks this enum
/// against the JSON file.
#[error_code]
pub enum PricelandError {
    #[msg("Config already initialized")]
    AlreadyInitialized,
    #[msg("Caller is not the admin")]
    Unauthorized,
    #[msg("Bids, locks and checkpoints are paused")]
    Paused,
    #[msg("Player account already exists")]
    AlreadyRegistered,
    #[msg("Player account does not exist")]
    NotRegistered,
    #[msg("Period already open")]
    PeriodAlreadyOpen,
    #[msg("Period not open")]
    PeriodNotOpen,
    #[msg("Too early to open or bid on this period")]
    OutsideOpenWindow,
    #[msg("Band index out of range")]
    InvalidBand,
    #[msg("Auction for this slot has ended (now >= slot start)")]
    AuctionClosed,
    #[msg("Slot auction was locked")]
    SlotLocked,
    #[msg("First bid below minimum bid")]
    BelowMinBid,
    #[msg("Bid below the minimum raise")]
    BidTooLow,
    #[msg("Wallet balance too low")]
    InsufficientFunds,
    #[msg("Lock only allowed in the last lockWindowSecs before slot start")]
    NotInLockWindow,
    #[msg("Slot has no top bid")]
    NoTopBid,
    #[msg("Lock bid plus fee exceeds maxCost")]
    LockCostExceedsMax,
    #[msg("Oracle account is not the configured feed")]
    OracleWrongAccount,
    #[msg("Oracle account not owned by the oracle program")]
    OracleWrongOwner,
    #[msg("Oracle decimals are not 8")]
    OracleBadDecimals,
    #[msg("Oracle answer is zero or negative")]
    OracleBadAnswer,
    #[msg("Oracle observation too old or in the future")]
    OracleStale,
    #[msg("Oracle observation not newer than last checkpoint")]
    OracleNotNewer,
    #[msg("Price outside the band range")]
    PriceOutOfRange,
    #[msg("No checkpoint yet at or after the period end")]
    PeriodNotCovered,
    #[msg("Caller is not the slot winner")]
    NotWinner,
    #[msg("Rent already claimed for this slot")]
    AlreadyClaimed,
    #[msg("Refund balance is zero")]
    NothingToRefund,
    #[msg("Period already swept")]
    AlreadySwept,
    #[msg("Not every owned slot of the period has claimed")]
    SweepNotAllowed,
    #[msg("Amount exceeds the treasury balance")]
    InsufficientTreasury,
    #[msg("Value does not fit u64")]
    MathOverflow,
}
