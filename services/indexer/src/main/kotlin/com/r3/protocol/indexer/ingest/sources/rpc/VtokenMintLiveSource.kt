package com.r3.protocol.indexer.ingest.sources.rpc

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.sources.decorator.CompositeSolanaSource
import software.sava.core.accounts.PublicKey

/**
 * Live source for one vToken mint's stream: [WebsocketSource] merged with
 * [TokenAccountChangeSource] via [CompositeSolanaSource], because neither alone is a complete
 * view of transfers of this mint.
 *
 * [WebsocketSource] (`logsSubscribe`) catches everything that mentions the mint account —
 * `TransferChecked`, `MintTo`/`Burn`, `SetAuthority`, any vault-program instruction that merely
 * references it — but never a plain `Transfer`, which doesn't reference the mint at all.
 * [TokenAccountChangeSource] catches plain `Transfer` (and `TransferChecked`) by watching token
 * *account* state instead, but can't see anything that only touches the mint account itself (a
 * different, smaller on-chain layout than a token account, so it never matches that source's
 * filter). Together their coverage adds up to everything that matters for this mint.
 *
 * [mintSubscriptionClient] must be a client dedicated to this mint, not shared with any other
 * stream: `programSubscribe`'s subscription bookkeeping is keyed by (program, commitment) only,
 * not by filter, so one connection can't host more than one differently-filtered subscription
 * against the Token Program — [TokenAccountChangeSource] needs its own connection per mint.
 */
fun vtokenMintLiveSource(
    sharedClient: SolanaClient,
    mintSubscriptionClient: SolanaClient,
    mint: PublicKey,
): CompositeSolanaSource = CompositeSolanaSource(
    listOf(
        WebsocketSource(sharedClient, mint),
        TokenAccountChangeSource(mintSubscriptionClient, mint),
    )
)
