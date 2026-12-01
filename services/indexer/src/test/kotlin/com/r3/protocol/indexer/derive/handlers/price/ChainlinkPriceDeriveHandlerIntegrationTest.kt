package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.VtokenPriceOracle
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_PRICE_EVENT
import com.r3.protocol.indexer.support.PostgresExtension
import com.zaxxer.hikari.HikariDataSource
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import tools.jackson.databind.json.JsonMapper
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.Base64

/** Runs the devnet cache update of [ChainlinkPriceDecoderTest] through the handler into Postgres. */
@ExtendWith(PostgresExtension::class)
class ChainlinkPriceDeriveHandlerIntegrationTest(private val dataSource: HikariDataSource) {
    private val dsl get() = DSL.using(dataSource, SQLDialect.POSTGRES)

    private val oracle = VtokenPriceOracle(
        vtokenMint = PublicKey.fromBase58Encoded("11111111111111111111111111111113"),
        oracleProgramId = PublicKey.fromBase58Encoded("BXpjUkCzX8Whdb9Xk6ARCUkTDrMAMtVH2fXXx4HodMmq"),
        wrapperConfig = PublicKey.fromBase58Encoded("2BuqdyKAa5ExD5ctqc2MuMV9pPAgheJosdxXr49e6fzc"),
        priceFeed = PublicKey.fromBase58Encoded("D3mXKCe8fNKxj7MUvyVW29PfiqmHmqp8B6BHuR1M9q3A"),
    )

    private val handler = ChainlinkPriceDeriveHandler(VTokenPriceEventDbStore(dataSource), oracle)

    @BeforeEach
    fun reset() {
        dsl.deleteFrom(VTOKEN_PRICE_EVENT).execute()
    }

    @Test
    fun `records the cached oracle price as a vToken price`() {
        handler.handle(fixtureTransaction(), dsl)

        val row = dsl.selectFrom(VTOKEN_PRICE_EVENT).fetchSingle()
        assertEquals(oracle.vtokenMint, row.mint)
        assertEquals(1020025L, row.priceRaw)
        assertEquals(ChainlinkPriceDecoder.SOURCE_EVENT_TYPE, row.sourceEventType)
        assertEquals(SIGNATURE, row.signature)
        assertEquals(503390234L, row.slot)
        assertEquals(
            OffsetDateTime.of(2026, 9, 24, 8, 56, 12, 0, ZoneOffset.UTC).toInstant(),
            row.onChainTimestamp.toInstant(),
        )
    }

    @Test
    fun `re-deriving the cache update does not duplicate its price`() {
        handler.handle(fixtureTransaction(), dsl)
        handler.handle(fixtureTransaction(), dsl)

        assertEquals(1, dsl.fetchCount(VTOKEN_PRICE_EVENT))
    }

    private fun fixtureTransaction(): Transaction {
        val fixture = checkNotNull(javaClass.getResourceAsStream(FIXTURE)) { "missing $FIXTURE" }
            .use { JsonMapper.builder().build().readTree(it) }
        return Transaction(
            row = RawTransactionRow(
                id = 1L,
                signature = fixture.required("signature").asString(),
                slot = fixture.required("slot").asLong(),
                orderInSlot = 0L,
                txData = Base64.getDecoder().decode(fixture.required("transaction").asString()),
                metadataJson = fixture.required("meta").toString(),
            ),
            selectedInstructionIndex = null,
            events = emptyList(),
        )
    }

    private companion object {
        /** Real devnet transaction. */
        const val FIXTURE = "/oracle/devnet-update-chainlink-stream-cache.json"
        const val SIGNATURE =
            "3c62Ly6DsbZL4rShKrSNvT2d7U9BudCrnd58sNaPnaepjWveMu4bshDL5bGB3dwGXG9BfK9RJnd7xPNVrgAwSEEV"
    }
}
