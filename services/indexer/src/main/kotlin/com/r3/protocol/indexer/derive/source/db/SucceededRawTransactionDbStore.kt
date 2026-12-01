package com.r3.protocol.indexer.derive.source.db

import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.derive.source.api.RawTransactionStore
import com.r3.protocol.indexer.jooq.tables.SucceededRawTransaction.Companion.SUCCEEDED_RAW_TRANSACTION
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import javax.sql.DataSource

/**
 * Reads from the succeeded-transactions view: failed transactions land in raw_transaction too,
 * and their logs must not feed event derivation.
 */
class SucceededRawTransactionDbStore(private val dataSource: DataSource) : RawTransactionStore {
    override fun readAfter(
        lastProcessedSlot: Long,
        lastProcessedOrderInSlot: Long,
        limit: Int,
    ): List<RawTransactionRow> {
        val capped = limit.coerceIn(1, 2_000)
        val dsl = DSL.using(dataSource, SQLDialect.POSTGRES)
        return dsl.select(
            SUCCEEDED_RAW_TRANSACTION.ID,
            SUCCEEDED_RAW_TRANSACTION.SIGNATURE,
            SUCCEEDED_RAW_TRANSACTION.SLOT,
            SUCCEEDED_RAW_TRANSACTION.ORDER_IN_SLOT,
            SUCCEEDED_RAW_TRANSACTION.TX_DATA,
            SUCCEEDED_RAW_TRANSACTION.METADATA,
        )
            .from(SUCCEEDED_RAW_TRANSACTION)
            .where(
                SUCCEEDED_RAW_TRANSACTION.SLOT.gt(lastProcessedSlot)
                    .or(
                        SUCCEEDED_RAW_TRANSACTION.SLOT.eq(lastProcessedSlot)
                            .and(SUCCEEDED_RAW_TRANSACTION.ORDER_IN_SLOT.gt(lastProcessedOrderInSlot))
                    )
            )
            .orderBy(SUCCEEDED_RAW_TRANSACTION.SLOT.asc(), SUCCEEDED_RAW_TRANSACTION.ORDER_IN_SLOT.asc())
            .limit(capped)
            .fetch()
            .mapNotNull { row ->
                val id = row.get(SUCCEEDED_RAW_TRANSACTION.ID) ?: return@mapNotNull null
                val signature = row.get(SUCCEEDED_RAW_TRANSACTION.SIGNATURE) ?: return@mapNotNull null
                val slot = row.get(SUCCEEDED_RAW_TRANSACTION.SLOT) ?: return@mapNotNull null
                val orderInSlot = row.get(SUCCEEDED_RAW_TRANSACTION.ORDER_IN_SLOT) ?: return@mapNotNull null
                val txData = row.get(SUCCEEDED_RAW_TRANSACTION.TX_DATA) ?: return@mapNotNull null
                val metadataJson = row.get(SUCCEEDED_RAW_TRANSACTION.METADATA)?.data() ?: return@mapNotNull null
                RawTransactionRow(id, signature, slot, orderInSlot, txData, metadataJson)
            }
    }
}
