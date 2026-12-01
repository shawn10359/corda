package com.r3.protocol.indexer.derive.handlers.vtoken

import com.r3.protocol.indexer.derive.dispatch.core.DeriveHandler
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

class VTokenBalanceChangeHandler(
    private val store: VTokenBalanceChangeStore,
    vTokenMint: PublicKey,
) : DeriveHandler {
    private val decoder = VTokenBalanceChangeDecoder(vTokenMint)

    override fun handle(transaction: Transaction, tx: DSLContext) {
        decoder.decode(transaction.row).forEach { change ->
            store.upsert(change, tx)
        }
    }
}
