package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.jooq.tables.references.RAW_TRANSACTION
import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_PRICE_EVENT
import org.jooq.DSLContext
import org.jooq.Field
import org.jooq.SelectField
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneOffset

/**
 * One UTC day's valuation of a vToken: its NAV.
 *
 * @property ts when the day's last price, of any kind, was recorded.
 * @property sourceEventType the source of [priceRaw]: the oracle's when it priced the day.
 */
data class DailyNavPoint(
    val date: LocalDate,
    val ts: OffsetDateTime,
    val priceRaw: Long,
    val sourceEventType: String,
)

/**
 * The vToken's NAV per UTC day, ascending, from `vtoken_price_event`: the rule the PnL projector
 * values holdings by and `/api/vtoken/nav` serves, so the two cannot disagree.
 */
object DailyNav {
    /** When a price row counts as recorded: its transaction's block time, else its on-chain time. */
    val NAV_TS: Field<OffsetDateTime?> = DSL.coalesce(RAW_TRANSACTION.BLOCK_TIME, VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP)

    /**
     * One NAV per UTC day, oldest first.
     * Price: the latest oracle price as of the day, carried forward over days the oracle did not
     * push. Only before the oracle's first price (or for vaults without an oracle) is it the day's
     * latest settlement price: what that trade executed at, within the vault's tolerance of the
     * oracle, not the holding's value.
     * Time: the day's latest price row of any kind, by its transaction's block time, the same
     * clock investor balances are timed by. An investor whose settlement lands after the
     * oracle's push is then already holding at the day's time, and gets that day's snapshot.
     * [from] limits the result to that UTC day and later.
     */
    fun load(tx: DSLContext, mint: PublicKey, from: LocalDate? = null): List<DailyNavPoint> {
        val latestByDate = sortedMapOf<LocalDate, DailyNavPoint>()
        val oraclePriceByDate = mutableMapOf<LocalDate, Long>()
        val navTs = NAV_TS.`as`("nav_ts")
        selectPriced(tx, mint, navTs, VTOKEN_PRICE_EVENT.PRICE_RAW, VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE)
            .and(from?.let { NAV_TS.ge(it.utcStart()) } ?: DSL.noCondition())
            .orderBy(navTs, VTOKEN_PRICE_EVENT.ID)
            .fetch()
            .forEach { row ->
                val ts = row[navTs]!!
                val date = ts.withOffsetSameInstant(ZoneOffset.UTC).toLocalDate()
                val priceRaw = row[VTOKEN_PRICE_EVENT.PRICE_RAW]!!
                val sourceEventType = row[VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE]!!
                // Ascending fetch order - last write per date wins
                latestByDate[date] = DailyNavPoint(date, ts, priceRaw, sourceEventType)
                if (sourceEventType == ChainlinkPriceDecoder.SOURCE_EVENT_TYPE) {
                    oraclePriceByDate[date] = priceRaw
                }
            }
        var lastOraclePrice: Long? = from?.let { latestOraclePriceBefore(tx, mint, it) }
        return latestByDate.map { (date, latest) ->
            lastOraclePrice = oraclePriceByDate[date] ?: lastOraclePrice
            lastOraclePrice
                ?.let { latest.copy(priceRaw = it, sourceEventType = ChainlinkPriceDecoder.SOURCE_EVENT_TYPE) }
                ?: latest
        }
    }

    /** The NAV time ([DailyNavPoint.ts]) of the last priced day before [date], or null if none. */
    fun latestTsBefore(tx: DSLContext, mint: PublicKey, date: LocalDate): OffsetDateTime? =
        selectPriced(tx, mint, DSL.max(NAV_TS))
            .and(NAV_TS.lt(date.utcStart()))
            .fetchOne(0, OffsetDateTime::class.java)

    /** The oracle price [load] carries into [date]: the latest one recorded before it, or null if none. */
    private fun latestOraclePriceBefore(tx: DSLContext, mint: PublicKey, date: LocalDate): Long? =
        selectPriced(tx, mint, VTOKEN_PRICE_EVENT.PRICE_RAW)
            .and(VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE.eq(ChainlinkPriceDecoder.SOURCE_EVENT_TYPE))
            .and(NAV_TS.lt(date.utcStart()))
            .orderBy(NAV_TS.desc(), VTOKEN_PRICE_EVENT.ID.desc())
            .limit(1)
            .fetchOne(VTOKEN_PRICE_EVENT.PRICE_RAW)

    /** [fields] of the mint's priced rows, joined to their transactions for [NAV_TS]. */
    private fun selectPriced(tx: DSLContext, mint: PublicKey, vararg fields: SelectField<*>) = tx.select(*fields)
        .from(VTOKEN_PRICE_EVENT)
        .leftJoin(RAW_TRANSACTION)
        .on(RAW_TRANSACTION.SIGNATURE.eq(VTOKEN_PRICE_EVENT.SIGNATURE))
        .where(VTOKEN_PRICE_EVENT.MINT.eq(mint))
        .and(VTOKEN_PRICE_EVENT.PRICE_RAW.isNotNull)

    private fun LocalDate.utcStart(): OffsetDateTime = atStartOfDay().atOffset(ZoneOffset.UTC)
}
