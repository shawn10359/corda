package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_PRICE_EVENT
import com.r3.protocol.indexer.support.PostgresExtension
import com.zaxxer.hikari.HikariDataSource
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import kotlin.test.Test
import kotlin.test.assertEquals

@ExtendWith(PostgresExtension::class)
class VTokenPriceEventDbStoreIntegrationTest(private val dataSource: HikariDataSource) {

    private val store = VTokenPriceEventDbStore(dataSource)
    private val dsl get() = DSL.using(dataSource, SQLDialect.POSTGRES)
    private val mint = PublicKey.fromBase58Encoded("11111111111111111111111111111114")

    @BeforeEach
    fun reset() {
        dsl.deleteFrom(VTOKEN_PRICE_EVENT).execute()
    }

    @Test
    fun `a repeated price on the same day moves that day's row to the later settlement`() {
        // A second investor settling at the same price must get a NAV point timed by its own
        // transaction, or the PnL projector sees no price at or after that investor's mint.
        store.upsert(listOf(priceEvent("sig-1", slot = 10L, ts = DAY)), dsl)
        store.upsert(listOf(priceEvent("sig-2", slot = 20L, ts = DAY + 90L)), dsl)

        assertEquals(listOf("sig-2" to 20L), rows())
    }

    @Test
    fun `re-deriving an older settlement leaves the day's row on the later one`() {
        store.upsert(listOf(priceEvent("sig-1", slot = 10L, ts = DAY)), dsl)
        store.upsert(listOf(priceEvent("sig-2", slot = 20L, ts = DAY + 90L)), dsl)
        store.upsert(listOf(priceEvent("sig-1", slot = 10L, ts = DAY)), dsl)

        assertEquals(listOf("sig-2" to 20L), rows())
    }

    @Test
    fun `the same price on another day, or another price on the same day, gets its own row`() {
        store.upsert(listOf(priceEvent("sig-1", slot = 10L, ts = DAY)), dsl)
        store.upsert(listOf(priceEvent("sig-2", slot = 20L, ts = DAY + 60L, priceRaw = 1_010_000L)), dsl)
        store.upsert(listOf(priceEvent("sig-3", slot = 30L, ts = DAY + 86_400L)), dsl)

        assertEquals(listOf("sig-1" to 10L, "sig-2" to 20L, "sig-3" to 30L), rows())
    }

    @Test
    fun `a settlement after the day's oracle price keeps the price it executed at`() {
        store.upsert(listOf(oraclePrice("oracle", slot = 10L, ts = DAY, priceRaw = ORACLE_PRICE)), dsl)
        store.upsert(listOf(priceEvent("settle", slot = 20L, ts = DAY + 90L)), dsl)

        assertEquals(
            listOf(
                PriceRow("oracle", 10L, ORACLE_PRICE, ChainlinkPriceDecoder.SOURCE_EVENT_TYPE),
                PriceRow("settle", 20L, 1_000_000L, "InvestmentSettled"),
            ),
            priceRows(),
        )
    }

    @Test
    fun `a settlement at the oracle's price gets its own row rather than moving the oracle's`() {
        store.upsert(listOf(oraclePrice("oracle", slot = 10L, ts = DAY, priceRaw = ORACLE_PRICE)), dsl)
        store.upsert(listOf(priceEvent("settle", slot = 20L, ts = DAY + 90L, priceRaw = ORACLE_PRICE)), dsl)

        assertEquals(
            listOf(
                PriceRow("oracle", 10L, ORACLE_PRICE, ChainlinkPriceDecoder.SOURCE_EVENT_TYPE),
                PriceRow("settle", 20L, ORACLE_PRICE, "InvestmentSettled"),
            ),
            priceRows(),
        )
    }

    private fun oraclePrice(
        signature: String,
        slot: Long,
        ts: Long,
        priceRaw: Long,
    ) = priceEvent(signature, slot, ts, priceRaw).copy(sourceEventType = ChainlinkPriceDecoder.SOURCE_EVENT_TYPE)

    private fun priceEvent(
        signature: String,
        slot: Long,
        ts: Long,
        priceRaw: Long = 1_000_000L,
    ) = VTokenPriceEvent(
        mint = mint,
        priceRaw = priceRaw,
        sourceEventType = "InvestmentSettled",
        activityId = slot,
        signature = signature,
        slot = slot,
        timestampSeconds = ts,
    )

    private fun rows(): List<Pair<String, Long>> = dsl
        .select(VTOKEN_PRICE_EVENT.SIGNATURE, VTOKEN_PRICE_EVENT.SLOT)
        .from(VTOKEN_PRICE_EVENT)
        .orderBy(VTOKEN_PRICE_EVENT.ID)
        .fetch { it[VTOKEN_PRICE_EVENT.SIGNATURE]!! to it[VTOKEN_PRICE_EVENT.SLOT]!! }

    private data class PriceRow(
        val signature: String,
        val slot: Long,
        val priceRaw: Long,
        val sourceEventType: String,
    )

    private fun priceRows(): List<PriceRow> = dsl
        .selectFrom(VTOKEN_PRICE_EVENT)
        .orderBy(VTOKEN_PRICE_EVENT.ID)
        .fetch { PriceRow(it.signature, it.slot, it.priceRaw, it.sourceEventType) }

    private companion object {
        const val ORACLE_PRICE = 1_021_891L

        // 2023-11-14T09:00:00Z — mid-day, so +90s and +60s stay on the same UTC date.
        const val DAY = 1_699_952_400L
    }
}
