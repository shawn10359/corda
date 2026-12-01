package com.r3.protocol.indexer

import software.sava.core.accounts.PublicKey

/**
 * A deployed vault and the vToken mint it issues.
 *
 * The two travel together because derived data splits along both lines: prices and balances are
 * keyed by mint, while deposits, redemptions and netting are keyed by vault, and the tables
 * holding those flows contain every vault on the cluster. Anything attributing a flow to a
 * position needs the pair — the mint alone cannot tell one vault's deposits from another's.
 */
data class VaultVtoken(
    val vault: PublicKey,
    val vtokenMint: PublicKey,
)
