package com.r3.protocol.indexer.derive.source.db

import com.r3.protocol.indexer.derive.source.api.DeriveCursor
import com.r3.protocol.indexer.derive.source.api.ProcessorCursorStore
import com.r3.protocol.indexer.jooq.tables.EventProcessorCursor.Companion.EVENT_PROCESSOR_CURSOR
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import javax.sql.DataSource

class DeriveDispatcherCursorDbStore(
    private val dataSource: DataSource,
) : ProcessorCursorStore {
    override fun readLastProcessedCursor(processorName: String): DeriveCursor =
        DSL.using(dataSource, SQLDialect.POSTGRES)
            .select(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_SLOT)
            .select(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_ORDER_IN_SLOT)
            .from(EVENT_PROCESSOR_CURSOR)
            .where(EVENT_PROCESSOR_CURSOR.PROCESSOR_NAME.eq(processorName))
            .fetchOne()
            ?.let { record ->
                DeriveCursor(
                    slot = record.get(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_SLOT) ?: 0L,
                    orderInSlot = record.get(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_ORDER_IN_SLOT) ?: 0L,
                )
            }
            ?: DeriveCursor(slot = 0L, orderInSlot = 0L)

    override fun advanceLastProcessedCursor(processorName: String, cursor: DeriveCursor) {
        upsertCursor(DSL.using(dataSource, SQLDialect.POSTGRES), processorName, cursor)
    }

    override fun advanceLastProcessedCursor(tx: DSLContext, processorName: String, cursor: DeriveCursor) {
        upsertCursor(tx, processorName, cursor)
    }

    private fun upsertCursor(dsl: DSLContext, processorName: String, cursor: DeriveCursor) {
        dsl.insertInto(EVENT_PROCESSOR_CURSOR)
            .set(EVENT_PROCESSOR_CURSOR.PROCESSOR_NAME, processorName)
            .set(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_SLOT, cursor.slot)
            .set(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_ORDER_IN_SLOT, cursor.orderInSlot)
            .set(EVENT_PROCESSOR_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
            .onConflict(EVENT_PROCESSOR_CURSOR.PROCESSOR_NAME)
            .doUpdate()
            .set(
                EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_SLOT,
                DSL.greatest(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_SLOT, DSL.value(cursor.slot))
            )
            .set(
                EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_ORDER_IN_SLOT,
                DSL.greatest(EVENT_PROCESSOR_CURSOR.LAST_PROCESSED_ORDER_IN_SLOT, DSL.value(cursor.orderInSlot))
            )
            .set(EVENT_PROCESSOR_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
            .execute()
    }
}
