package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.jooq.enums.VtokenBalanceEventType
import com.r3.protocol.indexer.jooq.tables.VtokenBalanceEvent.Companion.VTOKEN_BALANCE_EVENT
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
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import java.time.OffsetDateTime

@ExtendWith(PostgresExtension::class)
class VTokenBalancesQueryRoutesIntegrationTest(private val dataSource: HikariDataSource) {
    private val json = Json { ignoreUnknownKeys = true }
    private val defaultMint = PublicKey.fromBase58Encoded("11111111111111111111111111111111")
    private val otherMint = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val ownerA = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val ownerB = PublicKey.fromBase58Encoded("11111111111111111111111111111114")
    private val ownerC = PublicKey.fromBase58Encoded("11111111111111111111111111111115")

    @Test
    fun `balances route returns latest balance per owner for configured mint`() {
        seedVTokenBalanceRows()

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/vtoken/balances") {
                parameter("mint", defaultMint.toBase58())
            }
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            assertEquals(2L, payload.long("total"))
            assertEquals(20, payload.int("limit"))
            assertEquals(0, payload.int("offset"))

            val items = payload.array("items")
            assertEquals(2, items.size)
            assertEquals(listOf(ownerA.toBase58(), ownerB.toBase58()), items.map { it.obj().string("owner") })
            assertEquals(listOf(70L, 25L), items.map { it.obj().long("post_balance_raw") })
            assertEquals(listOf("sig-owner-a-new", "sig-owner-b-newer-id"), items.map { it.obj().string("signature") })

            val pagedResponse = client.get("/api/vtoken/balances") {
                parameter("mint", defaultMint.toBase58())
                parameter("limit", "1")
                parameter("offset", "1")
            }
            assertEquals(HttpStatusCode.OK, pagedResponse.status)
            val pagedPayload = json.parseToJsonElement(pagedResponse.bodyAsText()) as JsonObject
            val pagedItems = pagedPayload.array("items")
            assertEquals(1, pagedItems.size)
            assertEquals(ownerB.toBase58(), pagedItems.single().obj().string("owner"))
            assertEquals(25L, pagedItems.single().obj().long("post_balance_raw"))
        }
    }

    @Test
    fun `total-supply route returns total balance for provided mint`() {
        seedVTokenBalanceRows()

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/vtoken/total-supply") {
                parameter("mint", defaultMint.toBase58())
            }
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            assertEquals(defaultMint.toBase58(), payload.string("mint"))
            assertEquals(95L, payload.long("total_balance_raw"))
            assertEquals(2L, payload.long("owners_count"))
        }
    }

    @Test
    fun `balance route returns individual owner balance when owner and mint are provided`() {
        seedVTokenBalanceRows()

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/vtoken/balance") {
                parameter("mint", defaultMint.toBase58())
                parameter("owner", ownerA.toBase58())
            }
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            assertEquals(ownerA.toBase58(), payload.string("owner"))
            assertEquals(70L, payload.long("post_balance_raw"))
            assertEquals("sig-owner-a-new", payload.string("signature"))
            assertEquals(101L, payload.long("slot"))
        }
    }

    private fun seedVTokenBalanceRows() {
        val now = OffsetDateTime.parse("2026-06-12T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.deleteFrom(VTOKEN_BALANCE_EVENT).execute()

        db.insertInto(VTOKEN_BALANCE_EVENT)
            .columns(
                VTOKEN_BALANCE_EVENT.ID,
                VTOKEN_BALANCE_EVENT.SIGNATURE,
                VTOKEN_BALANCE_EVENT.SLOT,
                VTOKEN_BALANCE_EVENT.MINT,
                VTOKEN_BALANCE_EVENT.OWNER,
                VTOKEN_BALANCE_EVENT.EVENT_TYPE,
                VTOKEN_BALANCE_EVENT.DELTA_RAW,
                VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW,
                VTOKEN_BALANCE_EVENT.ON_CHAIN_TIMESTAMP,
                VTOKEN_BALANCE_EVENT.INDEXER_UPDATED_AT,
            )
            .values(
                1L, "sig-owner-a-old", 100L, defaultMint, ownerA, VtokenBalanceEventType.TRANSFER, 10L, 50L,
                now.minusMinutes(
                    3
                ),
                now.minusMinutes(3)
            )
            .values(
                2L, "sig-owner-a-new", 101L, defaultMint, ownerA, VtokenBalanceEventType.TRANSFER, 20L, 70L,
                now.minusMinutes(
                    2
                ),
                now.minusMinutes(2)
            )
            .values(
                3L, "sig-owner-b-old", 99L, defaultMint, ownerB, VtokenBalanceEventType.TRANSFER, 5L, 20L,
                now.minusMinutes(
                    4
                ),
                now.minusMinutes(4)
            )
            .values(
                4L, "sig-owner-b-newer-id", 99L, defaultMint, ownerB, VtokenBalanceEventType.TRANSFER, 5L, 25L,
                now.minusMinutes(
                    1
                ),
                now.minusMinutes(1)
            )
            .values(5L, "sig-other-mint", 150L, otherMint, ownerC, VtokenBalanceEventType.TRANSFER, 50L, 999L, now, now)
            .execute()
    }
}
