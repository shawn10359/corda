package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.derive.handlers.price.ChainlinkPriceDecoder
import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_PRICE_EVENT
import com.r3.protocol.indexer.support.PostgresExtension
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.request.get
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import java.time.OffsetDateTime
import java.time.ZoneOffset

@ExtendWith(PostgresExtension::class)
class VTokenDailyNavQueryRoutesIntegrationTest(private val dataSource: HikariDataSource) {
    private val json = Json { ignoreUnknownKeys = true }
    private val dsl get() = DSL.using(dataSource, SQLDialect.POSTGRES)
    private val mint = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val otherMint = PublicKey.fromBase58Encoded("11111111111111111111111111111113")

    @BeforeEach
    fun reset() {
        dsl.deleteFrom(VTOKEN_PRICE_EVENT).execute()
    }

    @Test
    fun `nav route returns one price per day, the oracle's when it priced the day`() {
        // Day 1: a settlement only. Day 2: the oracle, then a later settlement within tolerance of it.
        insertPrice("settle-1", mint, 1_000_000L, "InvestmentSettled", DAY_1.withHour(10))
        insertPrice("oracle-2", mint, 1_022_593L, ChainlinkPriceDecoder.SOURCE_EVENT_TYPE, DAY_2.withHour(9))
        insertPrice("settle-2", mint, 1_021_891L, "InvestmentSettled", DAY_2.withHour(10))
        insertPrice("other-mint", otherMint, 5_000_000L, "InvestmentSettled", DAY_2.withHour(11))

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/vtoken/nav") {
                parameter("mint", mint.toBase58())
            }
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            assertEquals(mint.toBase58(), payload.string("mint"))
            val items = payload.array("items").map { it.obj() }
            assertEquals(listOf("2026-10-01", "2026-10-02"), items.map { it.string("date") })
            assertEquals(listOf(1_000_000L, 1_022_593L), items.map { it.long("price_raw") })
            assertEquals(
                listOf("InvestmentSettled", ChainlinkPriceDecoder.SOURCE_EVENT_TYPE),
                items.map { it.string("source_event_type") },
            )
            // The day is timed by its latest price of any kind: the later settlement.
            assertEquals("2026-10-02T10:00:00Z", items[1].string("timestamp"))
        }
    }

    @Test
    fun `nav route carries the oracle price forward over days it did not push`() {
        // Day 1: the oracle. Day 2: only a settlement, whose price must not become the day's NAV.
        insertPrice("oracle-1", mint, 1_022_593L, ChainlinkPriceDecoder.SOURCE_EVENT_TYPE, DAY_1.withHour(9))
        insertPrice("settle-2", mint, 100_000_000L, "InvestmentSettled", DAY_2.withHour(10))

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/vtoken/nav") {
                parameter("mint", mint.toBase58())
            }
            assertEquals(HttpStatusCode.OK, response.status)

            val items = (json.parseToJsonElement(response.bodyAsText()) as JsonObject).array("items").map { it.obj() }
            assertEquals(listOf("2026-10-01", "2026-10-02"), items.map { it.string("date") })
            assertEquals(listOf(1_022_593L, 1_022_593L), items.map { it.long("price_raw") })
            assertEquals(
                listOf(ChainlinkPriceDecoder.SOURCE_EVENT_TYPE, ChainlinkPriceDecoder.SOURCE_EVENT_TYPE),
                items.map { it.string("source_event_type") },
            )
        }
    }

    @Test
    fun `nav route requires a mint`() {
        testApplication {
            installQueryApi(dataSource, json)

            assertEquals(HttpStatusCode.BadRequest, client.get("/api/vtoken/nav").status)
        }
    }

    private fun insertPrice(
        signature: String,
        mint: PublicKey,
        priceRaw: Long,
        sourceEventType: String,
        ts: OffsetDateTime,
    ) {
        dsl.insertInto(VTOKEN_PRICE_EVENT)
            .set(VTOKEN_PRICE_EVENT.SIGNATURE, signature)
            .set(VTOKEN_PRICE_EVENT.SLOT, ts.toEpochSecond())
            .set(VTOKEN_PRICE_EVENT.MINT, mint)
            .set(VTOKEN_PRICE_EVENT.PRICE_RAW, priceRaw)
            .set(VTOKEN_PRICE_EVENT.SOURCE_EVENT_TYPE, sourceEventType)
            .set(VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP, ts)
            .execute()
    }

    private companion object {
        val DAY_1: OffsetDateTime = OffsetDateTime.of(2026, 10, 1, 0, 0, 0, 0, ZoneOffset.UTC)
        val DAY_2: OffsetDateTime = DAY_1.plusDays(1)
    }
}
