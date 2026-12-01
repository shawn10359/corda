package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.jooq.tables.InvestorPnlDailySnapshot.Companion.INVESTOR_PNL_DAILY_SNAPSHOT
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
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import java.time.LocalDate
import kotlin.test.Test

@ExtendWith(PostgresExtension::class)
class InvestorPnlQueryRoutesIntegrationTest(private val dataSource: HikariDataSource) {
    private val json = Json { ignoreUnknownKeys = true }
    private val mint = PublicKey.fromBase58Encoded("11111111111111111111111111111112")

    // Seven consecutive NAV dates, value rising by 10 000 USDC/day, no cash flows — isolates the
    // windowing arithmetic itself from the deposit/redemption logic (covered separately in
    // InvestorPnlDbStoreIntegrationTest).
    private val day0: LocalDate = LocalDate.of(2026, 1, 5)
    private fun seedSevenDayHistory(investor: PublicKey) {
        for (n in 0..6) {
            insertSnapshot(investor, day0.plusDays(n.toLong()), valueUsdcRaw = 1_000_000L + n * 10_000L)
        }
    }

    @Test
    fun `last-5-business-days window returns every point from exactly 5 rows back`() {
        val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
        seedSevenDayHistory(investor)

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("mint", mint.toBase58())
                parameter("window", "last-5-business-days")
            }
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            val points = payload.array("points").map { it.obj() }
            assertEquals(6, points.size) // 5 business days back through today, inclusive of both ends
            assertEquals(day0.plusDays(1).toString(), points.first().string("date"))
            assertEquals(1_010_000L, points.first().long("value_usdc_raw"))
            assertEquals(day0.plusDays(6).toString(), points.last().string("date"))
            assertEquals(1_060_000L, points.last().long("value_usdc_raw"))
            // Ascending by date, one row per NAV date, no gaps.
            assertEquals((1..6).map { day0.plusDays(it.toLong()).toString() }, points.map { it.string("date") })

            // `windows.last_5_business_days` is the same start/end/pnl a caller used to have to
            // derive itself from `points` — asserting it here is what pins the two no longer
            // being two implementations of the same rule.
            val last5 = payload["windows"]!!.obj().let { it["last_5_business_days"]!!.obj() }
            assertEquals(true, last5.bool("available"))
            assertEquals(day0.plusDays(1).toString(), last5.string("start_date"))
            assertEquals(day0.plusDays(6).toString(), last5.string("end_date"))
            assertEquals(1_010_000L, last5.long("start_value_usdc_raw"))
            assertEquals(1_060_000L, last5.long("end_value_usdc_raw"))
            assertEquals(50_000L, last5.long("pnl_usdc_raw")) // no cash flows: just the value delta
        }
    }

    @Test
    fun `last-30-days window clamps to the earliest available snapshot when history is shorter`() {
        val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111114")
        seedSevenDayHistory(investor)

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("mint", mint.toBase58())
                parameter("window", "last-30-days")
            }
            assertEquals(HttpStatusCode.OK, response.status)

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            assertEquals("last_30_calendar_days", payload.string("window"))
            val points = payload.array("points").map { it.obj() }
            assertEquals(7, points.size) // clamped to all seven seeded days
            assertEquals(day0.toString(), points.first().string("date"))
            assertEquals(1_000_000L, points.first().long("value_usdc_raw"))
            assertEquals(day0.plusDays(6).toString(), points.last().string("date"))
            assertEquals(1_060_000L, points.last().long("value_usdc_raw"))

            // `windows` covers every window regardless of the `?window=` requested above — the
            // whole point of computing all three from one row fetch instead of one at a time.
            val windows = payload["windows"]!!.obj()
            val last5 = windows["last_5_business_days"]!!.obj()
            assertEquals(true, last5.bool("available"))
            assertEquals(day0.plusDays(1).toString(), last5.string("start_date"))
            val last365 = windows["last_365_days"]!!.obj()
            assertEquals(true, last365.bool("available"))
            assertEquals(day0.toString(), last365.string("start_date")) // clamped to all 7 seeded days too
        }
    }

    @Test
    fun `last-365-days window also clamps to the earliest available snapshot`() {
        val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111115")
        seedSevenDayHistory(investor)

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("mint", mint.toBase58())
                parameter("window", "last-365-days")
            }
            assertEquals(HttpStatusCode.OK, response.status)

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            assertEquals("last_365_calendar_days", payload.string("window"))
            assertEquals(7, payload.array("points").size)
        }
    }

    @Test
    fun `pnl route requires investor, mint and window query parameters`() {
        val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111116")

        testApplication {
            installQueryApi(dataSource, json)

            val missingWindow = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("mint", mint.toBase58())
            }
            assertEquals(HttpStatusCode.BadRequest, missingWindow.status)

            val missingMint = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("window", "last-5-business-days")
            }
            assertEquals(HttpStatusCode.BadRequest, missingMint.status)
        }
    }

    @Test
    fun `pnl route rejects an unknown window value`() {
        val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111117")

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("mint", mint.toBase58())
                parameter("window", "last-forever")
            }
            assertEquals(HttpStatusCode.BadRequest, response.status)
        }
    }

    @Test
    fun `pnl route returns a one-point series with every window unavailable for a single snapshot`() {
        // A pubkey never seeded by any test in this class — avoids depending on test execution order.
        val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111199")
        insertSnapshot(investor, day0, valueUsdcRaw = 1_000_000L)

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("mint", mint.toBase58())
                parameter("window", "last-5-business-days")
            }
            assertEquals(HttpStatusCode.OK, response.status)

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            val points = payload.array("points").map { it.obj() }
            assertEquals(listOf(day0.toString()), points.map { it.string("date") })
            assertEquals(1_000_000L, points.single().long("value_usdc_raw"))

            val windows = payload["windows"]!!.obj()
            listOf("last_5_business_days", "last_30_days", "last_365_days").forEach { key ->
                assertEquals(false, windows[key]!!.obj().bool("available"), key)
            }
        }
    }

    @Test
    fun `pnl route returns 404 when there are no snapshots`() {
        val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111198")

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/investor/pnl/daily") {
                parameter("investor", investor.toBase58())
                parameter("mint", mint.toBase58())
                parameter("window", "last-5-business-days")
            }
            assertEquals(HttpStatusCode.NotFound, response.status)
        }
    }

    private fun insertSnapshot(investor: PublicKey, date: LocalDate, valueUsdcRaw: Long) {
        DSL.using(dataSource, SQLDialect.POSTGRES)
            .insertInto(INVESTOR_PNL_DAILY_SNAPSHOT)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.INVESTOR, investor)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.VTOKEN_MINT, mint)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE, date)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.VTOKEN_BALANCE_RAW, 1_000_000L)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.PRICE_RAW, 1_000_000L)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.VALUE_USDC_RAW, valueUsdcRaw)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_DEPOSITS_SETTLED_USDC_RAW, 0L)
            .set(INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_REDEMPTIONS_SETTLED_USDC_RAW, 0L)
            .execute()
    }
}
