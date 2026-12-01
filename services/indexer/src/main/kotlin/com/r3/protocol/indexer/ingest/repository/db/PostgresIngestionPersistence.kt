package com.r3.protocol.indexer.ingest.repository.db

import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.jooq.tables.IndexerCursor
import org.jooq.DSLContext
import org.jooq.JSONB
import org.jooq.Query
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import javax.sql.DataSource
import com.r3.protocol.indexer.jooq.tables.RawTransaction as JooqRawTransaction

/**
 * JOOQ/JDBC implementation of [IngestionPersistence] for Postgres database.
 *
 * All methods perform blocking JDBC work and must be called from a thread that
 * tolerates blocking (e.g. [kotlinx.coroutines.Dispatchers.IO]).
 */
class PostgresIngestionPersistence(private val dataSource: DataSource) : IngestionPersistence {

    override fun ensureCursorRow() {
        val dsl = DSL.using(dataSource, SQLDialect.POSTGRES)
        dsl.insertInto(IndexerCursor.INDEXER_CURSOR)
            .set(IndexerCursor.INDEXER_CURSOR.ID, 1.toShort())
            .set(IndexerCursor.INDEXER_CURSOR.LAST_PROCESSED_SLOT, -1L)
            .set(IndexerCursor.INDEXER_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
            .onConflict(IndexerCursor.INDEXER_CURSOR.ID)
            .doNothing()
            .execute()
    }

    override fun readInitialSlot(): Long {
        val dsl = DSL.using(dataSource, SQLDialect.POSTGRES)
        return dsl.select(IndexerCursor.INDEXER_CURSOR.LAST_PROCESSED_SLOT)
            .from(IndexerCursor.INDEXER_CURSOR)
            .where(IndexerCursor.INDEXER_CURSOR.ID.eq(1.toShort()))
            .fetchOne(IndexerCursor.INDEXER_CURSOR.LAST_PROCESSED_SLOT)
            ?: -1L
    }

    override fun persistBatch(batch: DrainBatch) {
        dataSource.connection.use { connection ->
            connection.autoCommit = false
            val dsl = DSL.using(connection, SQLDialect.POSTGRES)
            try {
                upsertRawTransactions(dsl, batch.drainedTransactions)

                dsl.update(IndexerCursor.INDEXER_CURSOR)
                    .set(IndexerCursor.INDEXER_CURSOR.LAST_PROCESSED_SLOT, batch.advanceCursorTo)
                    .set(IndexerCursor.INDEXER_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
                    .where(IndexerCursor.INDEXER_CURSOR.ID.eq(1.toShort()))
                    .execute()

                connection.commit()
            } catch (error: Throwable) {
                runCatching { connection.rollback() }
                throw error
            }
        }
    }

    private fun upsertRawTransactions(dsl: DSLContext, transactions: List<RawTransaction>) {
        if (transactions.isEmpty()) return

        val queries: List<Query> = transactions.map { tx ->
            dsl.insertInto(JooqRawTransaction.RAW_TRANSACTION)
                .set(JooqRawTransaction.RAW_TRANSACTION.SIGNATURE, tx.signature)
                .set(JooqRawTransaction.RAW_TRANSACTION.SLOT, tx.slot)
                .set(JooqRawTransaction.RAW_TRANSACTION.ORDER_IN_SLOT, tx.orderInSlot)
                .set(JooqRawTransaction.RAW_TRANSACTION.TX_DATA, tx.txData)
                .set(
                    JooqRawTransaction.RAW_TRANSACTION.METADATA,
                    JSONB.valueOf(tx.metadataJson)
                )
                .set(JooqRawTransaction.RAW_TRANSACTION.SUCCEEDED, tx.succeeded)
                .set(JooqRawTransaction.RAW_TRANSACTION.VERSION, tx.version?.toShort())
                .set(JooqRawTransaction.RAW_TRANSACTION.BLOCK_TIME, tx.blockTime)
                .onConflict(JooqRawTransaction.RAW_TRANSACTION.SIGNATURE)
                .doUpdate()
                .set(
                    JooqRawTransaction.RAW_TRANSACTION.SLOT,
                    DSL.excluded(JooqRawTransaction.RAW_TRANSACTION.SLOT)
                )
                .set(
                    JooqRawTransaction.RAW_TRANSACTION.TX_DATA,
                    DSL.excluded(JooqRawTransaction.RAW_TRANSACTION.TX_DATA)
                )
                .set(
                    JooqRawTransaction.RAW_TRANSACTION.METADATA,
                    DSL.excluded(JooqRawTransaction.RAW_TRANSACTION.METADATA)
                )
                .set(
                    JooqRawTransaction.RAW_TRANSACTION.SUCCEEDED,
                    DSL.excluded(JooqRawTransaction.RAW_TRANSACTION.SUCCEEDED)
                )
                .set(
                    JooqRawTransaction.RAW_TRANSACTION.VERSION,
                    DSL.excluded(JooqRawTransaction.RAW_TRANSACTION.VERSION)
                )
                .set(
                    JooqRawTransaction.RAW_TRANSACTION.BLOCK_TIME,
                    DSL.excluded(JooqRawTransaction.RAW_TRANSACTION.BLOCK_TIME)
                )
        }
        dsl.batch(queries).execute()
    }
}
