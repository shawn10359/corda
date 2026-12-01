/// Fixed-point precision for vToken price. Price is stored as stablecoin per vToken
/// scaled by this factor (e.g. $1.00 = 1_000_000).
pub const PRICE_PRECISION: u64 = 1_000_000;

/// Required stablecoin mint decimals. The protocol's conversion and precision
/// assumptions (incl. `PRICE_PRECISION`) depend on stablecoin having exactly 6
/// decimals; a mint with any other value is rejected at vault init.
pub const STABLECOIN_DECIMALS: u8 = 6;

/// Required vToken mint decimals. `stablecoin_to_vtokens` / `vtokens_to_stablecoin` scale
/// only by `PRICE_PRECISION`, so they map one stablecoin atomic unit to one vToken
/// atomic unit at a $1.00 price — which holds only while both mints share the
/// same decimals. A mint with any other value is rejected at vault init.
pub const VTOKEN_DECIMALS: u8 = 6;

/// Basis points denominator. 1 bp = 0.01%, so 10_000 bp = 100%.
pub const BPS_DENOMINATOR: u64 = 10_000;

/// Maximum allowed entry fee (10%).
pub const ENTRY_FEE_MAX_BPS: u16 = 1_000;

/// Maximum allowed exit fee (10%).
pub const EXIT_FEE_MAX_BPS: u16 = 1_000;

/// Maximum allowed price tolerance band (10%). Settlement inputs whose
/// implied vToken price deviates from the oracle by more than this much
/// would be a nonsense input that we'd rather block than pass through.
/// Deliberately conservative: widening it requires a protocol upgrade rather
/// than a curator config change.
pub const PRICE_TOLERANCE_MAX_BPS: u16 = 1_000;
