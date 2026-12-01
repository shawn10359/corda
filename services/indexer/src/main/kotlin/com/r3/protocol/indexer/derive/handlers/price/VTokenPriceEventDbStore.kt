package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.derive.utils.epochSecondsToUtc
import com.r3.protocol.indexer.jooq.tables.VtokenPriceEvent.Companion.VTOKEN_PRICE_EVENT
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import java.time.ZoneOffset
import javax.sql.DataSource

class VTokenPriceEventDbStore(
    private val dataSource: DataSource,
) : VTokenPriceEventStore {

    /**
     * Keeps one row per mint, UTC day and price, pointing at the latest settlement at that price.
     * Repeated prices are not skipped: the PnL projector needs a price at or after each investor's
     * own settlement to start their chart (see InvestorPnlDbStore.loadNavByDate).
     *
     * A row only moves to a later slot, so re-deriving an older transaction leaves it alone.
     *
     * Oracle and settlement prices keep separate rows, so a settlement at the oracle's price never
     * moves the oracle's row: the PnL projector values a day at its oracle price when it has one
     * (see InvestorPnlDbStore.loadNavByDate).
     */
    override fun upsert(events: List<VTokenPriceEvent>, tx: DSLContext) {
        if (events.isEmpty()) return

        withTx(tx) { dsl ->
            events.filter { it.priceRaw >= 0L }.forEach { event -> upsertOne(dsl, event) }
        }
    }

    private fun upsertOne(dsl: DSLContext, event: VTokenPriceEvent) {
        val onChainTimestamp = epochSecondsToUtc(event.timestampSeconds)
        val dayStart = onChainTimestamp.toLocalDate().atStartOfDay().atOffset(ZoneOffset.UTC)
        val isOraclePrice = event.sourceEventType == ChainlinkPriceDecoder.SOURCE_EVENT_TYPE
        val sameKind = if (isOraclePrice) {
            VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE.eq(ChainlinkPriceDecoder.SOURCE_EVENT_TYPE)
        } else {
            VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE.ne(ChainlinkPriceDecoder.SOURCE_EVENT_TYPE)
        }

        val sameDayRow = dsl.select(VTOKEN_PRICE_EVENT.ID, VTOKEN_PRICE_EVENT.SLOT)
            .from(VTOKEN_PRICE_EVENT)
            .where(VTOKEN_PRICE_EVENT.MINT.eq(event.mint))
            .and(VTOKEN_PRICE_EVENT.PRICE_RAW.eq(event.priceRaw))
            .and(sameKind)
            .and(VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP.ge(dayStart))
            .and(VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP.lt(dayStart.plusDays(1)))
            .orderBy(VTOKEN_PRICE_EVENT.SLOT.desc(), VTOKEN_PRICE_EVENT.ID.desc())
            .limit(1)
            .fetchOne()

        if (sameDayRow != null) {
            if (event.slot > sameDayRow[VTOKEN_PRICE_EVENT.SLOT]!!) {
                dsl.update(VTOKEN_PRICE_EVENT)
                    .set(VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE, event.sourceEventType)
                    .set(VTOKEN_PRICE_EVENT.SIGNATURE, event.signature)
                    .set(VTOKEN_PRICE_EVENT.SLOT, event.slot)
                    .set(VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP, onChainTimestamp)
                    .set(VTOKEN_PRICE_EVENT.INDEXER_UPDATED_AT, DSL.currentOffsetDateTime())
                    .where(VTOKEN_PRICE_EVENT.ID.eq(sameDayRow[VTOKEN_PRICE_EVENT.ID]))
                    .execute()
            }
            return
        }

        dsl.insertInto(VTOKEN_PRICE_EVENT)
            .set(VTOKEN_PRICE_EVENT.MINT, event.mint)
            .set(VTOKEN_PRICE_EVENT.PRICE_RAW, event.priceRaw)
            .set(VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE, event.sourceEventType)
            .set(VTOKEN_PRICE_EVENT.SIGNATURE, event.signature)
            .set(VTOKEN_PRICE_EVENT.SLOT, event.slot)
            .set(VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP, onChainTimestamp)
            .onConflict(
                VTOKEN_PRICE_EVENT.MINT,
                VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE,
                VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP,
                VTOKEN_PRICE_EVENT.PRICE_RAW,
            )
            .doNothing()
            .execute()
    }

    private fun withTx(tx: DSLContext?, block: (DSLContext) -> Unit) {
        if (tx != null) {
            block(tx)
            return
        }
        DSL.using(dataSource, SQLDialect.POSTGRES).transaction { config ->
            block(DSL.using(config))
        }
    }
}
