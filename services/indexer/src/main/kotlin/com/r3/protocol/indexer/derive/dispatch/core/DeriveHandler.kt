package com.r3.protocol.indexer.derive.dispatch.core

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import org.jooq.DSLContext

/**
 * Processes a parsed transaction in the derive pipeline.
 *
 * Implementations are invoked by [DeriveDispatcher].
 * For a single raw row, multiple handlers may run concurrently.
 */
interface DeriveHandler {

    /**
     * Handles one parsed [transaction] using the provided jOOQ [tx].
     * Throws an exception to mark the row as failed (the dispatcher rolls back that row).
     * Method should not commit or rollback directly.
     */
    fun handle(transaction: Transaction, tx: DSLContext)
}
