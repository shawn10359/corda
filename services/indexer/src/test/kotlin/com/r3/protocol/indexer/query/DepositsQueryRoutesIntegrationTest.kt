package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.jooq.tables.DepositEvent.Companion.DEPOSIT_EVENT
import com.r3.protocol.indexer.jooq.tables.NettingDepositAggregate.Companion.NETTING_DEPOSIT_AGGREGATE
import com.r3.protocol.indexer.jooq.tables.RawTransaction.Companion.RAW_TRANSACTION
import com.r3.protocol.indexer.support.PostgresExtension
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.request.get
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import org.jooq.JSONB
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import java.time.OffsetDateTime

@ExtendWith(PostgresExtension::class)
class DepositsQueryRoutesIntegrationTest(private val dataSource: HikariDataSource) {
    private val json = Json {
        encodeDefaults = true
    }
    private val vault = PublicKey.NONE
    private val investorCreated = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val investorSettled = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val investorRejected = PublicKey.fromBase58Encoded("11111111111111111111111111111114")
    private val investorPartialNetting = PublicKey.fromBase58Encoded("11111111111111111111111111111115")

    @Test
    fun `deposits route returns created settled and rejected rows with settled filter support`() {
        seedDepositRows()

        testApplication {
            installQueryApi(dataSource, json)

            val allResponse = client.get("/api/deposits")
            assertEquals(HttpStatusCode.OK, allResponse.status)
            assertJsonResponseContentType(allResponse.contentType())

            val allPayload = json.decodeFromString<PaginatedResponse<DepositEventDto>>(allResponse.bodyAsText())
            assertEquals(3L, allPayload.total)
            assertEquals(20, allPayload.limit)
            assertEquals(0, allPayload.offset)
            val allItems = allPayload.items
            assertEquals(3, allItems.size)
            assertEquals(listOf(1003L, 1002L, 1001L), allItems.map { it.proposalId })
            assertFalse(allItems[0].settled)
            assertTrue(allItems[1].settled)
            assertFalse(allItems[2].settled)
            assertEquals(listOf(true, false, false), allItems.map { it.rejected })
            assertEquals(listOf(0L, 0L, 1_000L), allItems.map { it.remainingUsdcRaw })

            val settledResponse = client.get("/api/deposits") {
                parameter("settled", "true")
            }
            assertEquals(HttpStatusCode.OK, settledResponse.status)
            val settledPayload = json.decodeFromString<PaginatedResponse<DepositEventDto>>(settledResponse.bodyAsText())
            val settledItems = settledPayload.items
            assertEquals(1, settledItems.size)
            assertEquals(1002L, settledItems[0].proposalId)
            assertTrue(settledItems[0].settled)

            val openResponse = client.get("/api/deposits") {
                parameter("settled", "false")
            }
            assertEquals(HttpStatusCode.OK, openResponse.status)
            val openPayload = json.decodeFromString<PaginatedResponse<DepositEventDto>>(openResponse.bodyAsText())
            val openItems = openPayload.items
            assertEquals(2, openItems.size)
            assertEquals(listOf(1003L, 1001L), openItems.map { it.proposalId })
            assertTrue(openItems.all { !it.settled })
        }
    }

    @Test
    fun `deposits route includes partial netting information with remaining amount settled`() {
        seedPartialNettingDepositRows()

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/deposits")
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.decodeFromString<PaginatedResponse<DepositEventDto>>(response.bodyAsText())
            assertEquals(1L, payload.total)
            assertEquals(1, payload.items.size)

            val actual = payload.items.single()
            val expected = DepositEventDto(
                id = actual.id,
                investor = investorPartialNetting.toBase58(),
                proposalId = 2004L,
                batchSnapshotId = null,
                usdcAmountRaw = 10_000L,
                settledVtokensMintedRaw = 400L,
                investmentSettledFeeProfitRaw = 20L,
                createdActivityId = "10",
                settledActivityId = "12",
                createdSignature = "sig-partial-netting-created",
                settledSignature = "sig-partial-netting-settled",
                onChainDepositTimestamp = actual.onChainDepositTimestamp, // effectively do not compare timestamps
                onChainSettlementTimestamp = actual.onChainSettlementTimestamp,
                indexerDepositTimestamp = actual.indexerDepositTimestamp,
                indexerSettlementTimestamp = actual.indexerSettlementTimestamp,
                nettedUsdcRaw = 6_000L,
                remainingUsdcRaw = 0L,
                settled = true,
            )
            assertEquals(expected, actual)
        }
    }

    @Test
    fun `deposits route serializes a full-range u64 proposal_id as an unsigned decimal string`() {
        // `proposal_id` is a Solana u64 derived from a SHA-256 hash, so it spans
        // the full 64-bit range and is stored here as a (possibly negative)
        // signed bigint. corda-rr's portfolio view dedups the chain-derived row
        // and this indexer-derived row by `proposal_id`. If the id crosses the
        // wire as a JSON *number* it diverges from the chain reader's unsigned
        // bigint two ways lose precision in JS `JSON.parse` and flip to negative.

        // u64 max = 18446744073709551615, stored as the signed Long -1. Emitting
        // it as an unsigned decimal string keeps both sides byte-identical.
        val u64Max = -1L

        seedSingleDeposit(proposalId = u64Max)

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/deposits")
            assertEquals(HttpStatusCode.OK, response.status)

            val body = response.bodyAsText()
            // Quoted (survives JS precision) and unsigned (not "-1").
            assertTrue(
                body.contains("\"proposal_id\":\"18446744073709551615\""),
                "expected an unsigned u64 string, body was: $body",
            )
            assertFalse(
                body.contains("\"proposal_id\":-1"),
                "proposal_id must not leak the signed Long representation",
            )

            // …and it still round-trips back to the exact stored Long.
            val payload = json.decodeFromString<PaginatedResponse<DepositEventDto>>(body)
            assertEquals(u64Max, payload.items.single().proposalId)
        }
    }

    // Delete data to ensure test isolation
    private fun seedDepositRows() {
        val now = OffsetDateTime.parse("2026-06-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.transaction { configuration ->
            val tx = DSL.using(configuration)
            tx.deleteFrom(NETTING_DEPOSIT_AGGREGATE).execute()
            tx.deleteFrom(DEPOSIT_EVENT).execute()
            tx.deleteFrom(RAW_TRANSACTION).execute()
            insertDepositRawTransactions(tx)
            insertDepositEvents(tx, now)
        }
    }

    private fun seedPartialNettingDepositRows() {
        val now = OffsetDateTime.parse("2026-06-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.transaction { configuration ->
            val tx = DSL.using(configuration)
            tx.deleteFrom(NETTING_DEPOSIT_AGGREGATE).execute()
            tx.deleteFrom(DEPOSIT_EVENT).execute()
            tx.deleteFrom(RAW_TRANSACTION).execute()
            insertPartialNettingTransactions(tx)
            insertPartialNettingDeposit(tx, now)
            insertPartialNettingAggregate(tx, now)
        }
    }

    private fun insertPartialNettingTransactions(tx: org.jooq.DSLContext) {
        tx.insertInto(RAW_TRANSACTION)
            .columns(
                RAW_TRANSACTION.ID,
                RAW_TRANSACTION.SIGNATURE,
                RAW_TRANSACTION.SLOT,
                RAW_TRANSACTION.ORDER_IN_SLOT,
                RAW_TRANSACTION.TX_DATA,
                RAW_TRANSACTION.METADATA,
                RAW_TRANSACTION.SUCCEEDED,
            )
            .values(10L, "sig-partial-netting-created", 110L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(11L, "sig-partial-netting-matched", 111L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(12L, "sig-partial-netting-settled", 112L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .execute()
    }

    private fun insertPartialNettingDeposit(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        tx.insertInto(DEPOSIT_EVENT)
            .columns(
                DEPOSIT_EVENT.VAULT,
                DEPOSIT_EVENT.INVESTOR,
                DEPOSIT_EVENT.PROPOSAL_ID,
                DEPOSIT_EVENT.CREATED_ACTIVITY_ID,
                DEPOSIT_EVENT.CREATED_SIGNATURE,
                DEPOSIT_EVENT.CREATED_SLOT,
                DEPOSIT_EVENT.USDC_AMOUNT_RAW,
                DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_TIMESTAMP,
                DEPOSIT_EVENT.INDEXER_DEPOSIT_TIMESTAMP,
                DEPOSIT_EVENT.SETTLED_ACTIVITY_ID,
                DEPOSIT_EVENT.SETTLED_SIGNATURE,
                DEPOSIT_EVENT.SETTLED_SLOT,
                DEPOSIT_EVENT.SETTLED_VTOKENS_MINTED_RAW,
                DEPOSIT_EVENT.INVESTMENT_SETTLED_FEE_PROFIT_RAW,
                DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP,
                DEPOSIT_EVENT.INDEXER_SETTLEMENT_TIMESTAMP,
                DEPOSIT_EVENT.REJECTED_ACTIVITY_ID,
                DEPOSIT_EVENT.REJECTED_SLOT,
                DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP,
                DEPOSIT_EVENT.INDEXER_DEPOSIT_REJECTION_TIMESTAMP,
            )
            .values(
                vault, investorPartialNetting, 2004L, 10L, "sig-partial-netting-created", 110L, 10_000L,
                now.minusDays(2), now.minusDays(2),
                12L, "sig-partial-netting-settled", 112L, 400L, 20L, now.minusDays(1), now.minusDays(1),
                null, null, null, null,
            )
            .execute()
    }

    private fun insertPartialNettingAggregate(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        tx.insertInto(NETTING_DEPOSIT_AGGREGATE)
            .columns(
                NETTING_DEPOSIT_AGGREGATE.VAULT,
                NETTING_DEPOSIT_AGGREGATE.DEPOSITOR,
                NETTING_DEPOSIT_AGGREGATE.DEPOSIT_PROPOSAL_ID,
                NETTING_DEPOSIT_AGGREGATE.NETTED_USDC_RAW,
                NETTING_DEPOSIT_AGGREGATE.INDEXER_UPDATED_AT,
            )
            .values(vault, investorPartialNetting, 2004L, 6_000L, now.minusDays(1))
            .execute()
    }

    // Single created deposit under an arbitrary proposal_id, used by the
    // full-range u64 serialization regression test.
    private fun seedSingleDeposit(proposalId: Long) {
        val now = OffsetDateTime.parse("2026-06-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.transaction { configuration ->
            val tx = DSL.using(configuration)
            tx.deleteFrom(NETTING_DEPOSIT_AGGREGATE).execute()
            tx.deleteFrom(DEPOSIT_EVENT).execute()
            tx.deleteFrom(RAW_TRANSACTION).execute()
            tx.insertInto(RAW_TRANSACTION)
                .columns(
                    RAW_TRANSACTION.ID,
                    RAW_TRANSACTION.SIGNATURE,
                    RAW_TRANSACTION.SLOT,
                    RAW_TRANSACTION.ORDER_IN_SLOT,
                    RAW_TRANSACTION.TX_DATA,
                    RAW_TRANSACTION.METADATA,
                    RAW_TRANSACTION.SUCCEEDED,
                )
                .values(1L, "sig-created", 101L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
                .execute()
            tx.insertInto(DEPOSIT_EVENT)
                .columns(
                    DEPOSIT_EVENT.VAULT,
                    DEPOSIT_EVENT.INVESTOR,
                    DEPOSIT_EVENT.PROPOSAL_ID,
                    DEPOSIT_EVENT.CREATED_ACTIVITY_ID,
                    DEPOSIT_EVENT.CREATED_SIGNATURE,
                    DEPOSIT_EVENT.CREATED_SLOT,
                    DEPOSIT_EVENT.USDC_AMOUNT_RAW,
                    DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_TIMESTAMP,
                    DEPOSIT_EVENT.INDEXER_DEPOSIT_TIMESTAMP,
                    DEPOSIT_EVENT.SETTLED_ACTIVITY_ID,
                    DEPOSIT_EVENT.SETTLED_SIGNATURE,
                    DEPOSIT_EVENT.SETTLED_SLOT,
                    DEPOSIT_EVENT.SETTLED_VTOKENS_MINTED_RAW,
                    DEPOSIT_EVENT.INVESTMENT_SETTLED_FEE_PROFIT_RAW,
                    DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP,
                    DEPOSIT_EVENT.INDEXER_SETTLEMENT_TIMESTAMP,
                    DEPOSIT_EVENT.REJECTED_ACTIVITY_ID,
                    DEPOSIT_EVENT.REJECTED_SLOT,
                    DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP,
                    DEPOSIT_EVENT.INDEXER_DEPOSIT_REJECTION_TIMESTAMP,
                )
                .values(
                    vault, investorCreated, proposalId, 1L, "sig-created", 101L, 1_000L,
                    now.minusDays(3), now.minusDays(3),
                    null, null, null, null, null, null, null,
                    null, null, null, null,
                )
                .execute()
        }
    }

    private fun insertDepositRawTransactions(tx: org.jooq.DSLContext) {
        tx.insertInto(RAW_TRANSACTION)
            .columns(
                RAW_TRANSACTION.ID,
                RAW_TRANSACTION.SIGNATURE,
                RAW_TRANSACTION.SLOT,
                RAW_TRANSACTION.ORDER_IN_SLOT,
                RAW_TRANSACTION.TX_DATA,
                RAW_TRANSACTION.METADATA,
                RAW_TRANSACTION.SUCCEEDED,
            )
            .values(1L, "sig-created", 101L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(2L, "sig-settled-created", 102L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(3L, "sig-settled", 103L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(4L, "sig-rejected-created", 104L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(5L, "sig-rejected", 105L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .execute()
    }

    private fun insertDepositEvents(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        tx.insertInto(DEPOSIT_EVENT)
            .columns(
                DEPOSIT_EVENT.VAULT,
                DEPOSIT_EVENT.INVESTOR,
                DEPOSIT_EVENT.PROPOSAL_ID,
                DEPOSIT_EVENT.CREATED_ACTIVITY_ID,
                DEPOSIT_EVENT.CREATED_SIGNATURE,
                DEPOSIT_EVENT.CREATED_SLOT,
                DEPOSIT_EVENT.USDC_AMOUNT_RAW,
                DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_TIMESTAMP,
                DEPOSIT_EVENT.INDEXER_DEPOSIT_TIMESTAMP,
                DEPOSIT_EVENT.SETTLED_ACTIVITY_ID,
                DEPOSIT_EVENT.SETTLED_SIGNATURE,
                DEPOSIT_EVENT.SETTLED_SLOT,
                DEPOSIT_EVENT.SETTLED_VTOKENS_MINTED_RAW,
                DEPOSIT_EVENT.INVESTMENT_SETTLED_FEE_PROFIT_RAW,
                DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP,
                DEPOSIT_EVENT.INDEXER_SETTLEMENT_TIMESTAMP,
                DEPOSIT_EVENT.REJECTED_ACTIVITY_ID,
                DEPOSIT_EVENT.REJECTED_SLOT,
                DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_REJECTION_TIMESTAMP,
                DEPOSIT_EVENT.INDEXER_DEPOSIT_REJECTION_TIMESTAMP,
            )
            .values(depositCreatedValues(now))
            .values(depositSettledValues(now))
            .values(depositRejectedValues(now))
            .execute()
    }

    private fun depositCreatedValues(now: OffsetDateTime): List<Any?> = listOf(
        vault, investorCreated, 1001L, 1L, "sig-created", 101L, 1_000L,
        now.minusDays(3), now.minusDays(3),
        null, null, null, null, null, null, null,
        null, null, null, null,
    )

    private fun depositSettledValues(now: OffsetDateTime): List<Any?> = listOf(
        vault, investorSettled, 1002L, 2L, "sig-settled-created", 102L, 2_000L,
        now.minusDays(2), now.minusDays(2),
        3L, "sig-settled", 103L, 500L, 25L, now.minusDays(1), now.minusDays(1),
        null, null, null, null,
    )

    private fun depositRejectedValues(now: OffsetDateTime): List<Any?> = listOf(
        vault, investorRejected, 1003L, 4L, "sig-rejected-created", 104L, 3_000L,
        now.minusDays(1), now.minusDays(1),
        null, null, null, null, null, null, null,
        5L, 105L, now, now,
    )
}
