pub(crate) const CURATOR_ADDRESS_HEADER: &str = "x-curator-address";

/// PostHog's EU cloud, where `CURATOR_POSTHOG_HOST` is unset.
pub(crate) const DEFAULT_POSTHOG_HOST: &str = "https://eu.i.posthog.com";

/// Email domains whose Privy accounts are R3 staff or QA test accounts, never
/// investors. Their subdomains count too, such as `devnet.r3.com` and
/// `devnet.corda.xyz`. Analytics marks them so reports filter them out.
pub(crate) const INTERNAL_EMAIL_DOMAINS: &[&str] = &["r3.com", "corda.xyz"];

pub(crate) const DEFAULT_CURATOR_ADDRESS_FIELD_PATHS: &str = concat!(
    "curatorAddress,curator,curator.address,operatorAddress,operator.address,",
    "ownerAddress,walletAddress"
);

pub(crate) const FALLBACK_CURATOR_KEYS: &[&str] = &[
    "curatorAddress",
    "operatorAddress",
    "ownerAddress",
    "walletAddress",
];

pub(crate) const INDEXER_STATE_PATH: &str = "/api/curator/state";
pub(crate) const INDEXER_PROPOSALS_PATH: &str = "/api/curator/proposals";
pub(crate) const INDEXER_BATCH_SNAPSHOT_MEMBERS_PATH: &str = "/api/curator/batch-snapshot-members";
pub(crate) const INDEXER_WHITELIST_EVENTS_PATH: &str = "/api/vault/whitelist-events";
pub(crate) const INDEXER_INVESTORS_SUMMARY_PATH: &str = "/api/investors/summary";
pub(crate) const INDEXER_VTOKEN_PRICES_PATH: &str = "/api/vtoken/prices";
pub(crate) const INDEXER_VTOKEN_NAV_PATH: &str = "/api/vtoken/nav";
pub(crate) const INDEXER_VTOKEN_BALANCES_PATH: &str = "/api/vtoken/balances";
pub(crate) const INDEXER_VTOKEN_TOTAL_SUPPLY_PATH: &str = "/api/vtoken/total-supply";
pub(crate) const INDEXER_EMERGENCY_EVENTS_PATH: &str = "/api/vault/emergency-events";
pub(crate) const CURATOR_ACTION_PATH: &str = "/api/curator/actions";
