use anchor_lang::prelude::*;

#[error_code]
pub enum OracleError {
    #[msg("Failed to read price from oracle")]
    ReadError,

    #[msg("Decimals reported from oracle don't match expected from mint")]
    DecimalsMismatch,

    #[msg("Price format error: overflow")]
    PriceOverflow,

    #[msg("Price format error: underflow")]
    PriceUnderflow,

    #[msg("Feed account mismatch or misconfigured")]
    FeedAccountMismatch,

    #[msg("Illegal operation in production mode")]
    IllegalOperation,

    #[msg("Feed price is stale beyond configured threshold")]
    StalePrice,

    #[msg("Price report has already expired")]
    ExpiredPrice,

    #[msg("Attempt to move price backwards")]
    PriceRegression,

    #[msg("Signer is not authorised for this action")]
    Unauthorized,

    #[msg("Unsupported oracle type")]
    UnsupportedOracleType,

    #[msg("A feed id must be provided")]
    FeedIdRequired,

    #[msg("Staleness threshold must be a positive number of seconds")]
    StalenessThresholdCannotBeZero,

    #[msg("Verfication level insufficient")]
    InsufficientVerificationLevel,

    #[msg("Pyth Feed ID must be 32 bytes")]
    PythFeedIdMustBe32Bytes,

    #[msg("Pyth feed contains non-hex character")]
    FeedIdNonHexCharacter,

    #[msg("No Chainlink Report found")]
    ReportMissing,

    #[msg("Unexpected report verifier program id")]
    VerifierProgramIdMismatch,

    #[msg("Feed id does not match configured feed")]
    MismatchedFeedId,

    #[msg("Invalid decimals configuration - cannot add decimals")]
    InvalidDecimalsConfiguration,
}
