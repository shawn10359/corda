use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Vault deposits are currently paused")]
    DepositsPaused,

    #[msg("Vault redemptions are currently paused")]
    RedemptionsPaused,

    #[msg("Vault deposits are not paused")]
    DepositsNotPaused,

    #[msg("Vault redemptions are not paused")]
    RedemptionsNotPaused,

    #[msg("Emergency stop is already engaged")]
    EmergencyStopEngaged,

    #[msg("Emergency stop is not engaged")]
    EmergencyStopNotEngaged,

    #[msg("Vault is frozen by emergency stop")]
    VaultFrozen,

    #[msg("Unauthorized access")]
    Unauthorized,

    #[msg("Investment amount below minimum")]
    BelowMinimumInvestment,

    #[msg("Proposal already processed")]
    ProposalAlreadyProcessed,

    #[msg("Proposal not yet approved")]
    ProposalNotApproved,

    #[msg("Invalid NAV value")]
    InvalidNav,

    #[msg("Arithmetic overflow")]
    MathOverflow,

    #[msg("Invalid fee configuration")]
    InvalidFeeConfiguration,

    #[msg("Insufficient balance")]
    InsufficientBalance,

    #[msg("Auto-invest order must include at least one receipt")]
    EmptyOrder,

    #[msg("Too many receipts in auto-invest order")]
    TooManyReceipts,

    #[msg("Receipt does not belong to this vault")]
    ReceiptVaultMismatch,

    #[msg("Net amount exceeds remaining deposit")]
    NetAmountExceedsRemaining,

    #[msg("Cannot reject a partially netted proposal")]
    CannotRejectNettedProposal,

    #[msg("Cannot reject an investment already added to a snapshot")]
    CannotRejectBatchedInvestment,

    #[msg("Deposit fully netted, nothing to offramp")]
    FullyNettedDeposit,

    #[msg("Cannot cancel a partially offset redemption")]
    CannotCancelOffsetRedemption,

    #[msg("Cannot cancel a redemption already added to a snapshot")]
    CannotCancelBatchedRedemption,

    #[msg("Compliance authority is not configured")]
    ComplianceAuthorityNotConfigured,

    #[msg("Attestation has expired")]
    AttestationExpired,

    #[msg("Missing required Ed25519 attestation instruction")]
    MissingAttestationInstruction,

    #[msg("Attestation instruction payload is invalid")]
    InvalidAttestationInstruction,

    #[msg("Attestation signer does not match configured compliance authority")]
    InvalidAttestationSigner,

    #[msg("Attestation message does not match the investor request")]
    InvalidAttestationMessage,

    #[msg("Wallet is not whitelisted")]
    NotWhitelisted,

    #[msg("vToken mint authority must be the vault PDA")]
    InvalidVtokenMintAuthority,

    #[msg("vToken freeze authority must be the vault PDA")]
    InvalidVtokenFreezeAuthority,

    #[msg("Price oracle not configured")]
    PriceOracleNotConfigured,

    #[msg("Price oracle failed to fetch price")]
    PriceOracleFailure,

    #[msg("Required price oracle account not provided")]
    PriceOracleAccountMissing,

    #[msg("Caller-supplied implied vToken price falls outside the configured tolerance band")]
    PriceOutOfTolerance,

    #[msg("Snapshot totals have not been set yet (call set_*_snapshot_totals first)")]
    SnapshotNotPriced,

    #[msg("Oracle wrapper config account is invalid or does not match the vault's price feed")]
    InvalidOracleConfig,

    #[msg("Stablecoin mint must have 6 decimals")]
    InvalidStablecoinMintDecimals,

    #[msg("vToken mint must have 6 decimals")]
    InvalidVtokenMintDecimals,

    #[msg("Proposal account is not owned by the vault program")]
    InvalidProposalOwner,

    #[msg("Proposal does not belong to the snapshot being settled")]
    ProposalNotInSnapshot,

    #[msg("Snapshot has already settled all of its registered proposals")]
    SnapshotFullySettled,

    #[msg("Snapshot still has unresolved proposals and cannot be discarded")]
    SnapshotNotFullyResolved,
}
