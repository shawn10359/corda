package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.jooq.tables.NettingRedemptionAggregate.Companion.NETTING_REDEMPTION_AGGREGATE
import com.r3.protocol.indexer.jooq.tables.RawTransaction.Companion.RAW_TRANSACTION
import com.r3.protocol.indexer.jooq.tables.RedemptionEvent.Companion.REDEMPTION_EVENT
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
class RedemptionsQueryRoutesIntegrationTest(private val dataSource: HikariDataSource) {
    private val json = Json {
        encodeDefaults = true
    }
    private val vault = PublicKey.NONE
    private val investorCreated = PublicKey.fromBase58Encoded("11111111111111111111111111111115")
    private val investorSettled = PublicKey.fromBase58Encoded("11111111111111111111111111111116")
    private val investorCancelled = PublicKey.fromBase58Encoded("11111111111111111111111111111117")
    private val investorPartialNetting = PublicKey.fromBase58Encoded("11111111111111111111111111111118")

    @Test
    fun `redemptions route returns created settled and cancelled rows with settled filter support`() {
        seedRedemptionRows()

        testApplication {
            installQueryApi(dataSource, json)

            val allResponse = client.get("/api/redemptions")
            assertEquals(HttpStatusCode.OK, allResponse.status)
            assertJsonResponseContentType(allResponse.contentType())

            val allPayload = json.decodeFromString<PaginatedResponse<RedemptionEventDto>>(
                allResponse.bodyAsText(),
            )
            assertEquals(3L, allPayload.total)
            assertEquals(20, allPayload.limit)
            assertEquals(0, allPayload.offset)
            val allItems = allPayload.items
            assertEquals(3, allItems.size)
            assertEquals(listOf(2003L, 2002L, 2001L), allItems.map { it.proposalId })
            assertFalse(allItems[0].settled)
            assertTrue(allItems[1].settled)
            assertFalse(allItems[2].settled)

            val settledResponse = client.get("/api/redemptions") {
                parameter("settled", "true")
            }
            assertEquals(HttpStatusCode.OK, settledResponse.status)
            val settledPayload = json.decodeFromString<PaginatedResponse<RedemptionEventDto>>(
                settledResponse.bodyAsText(),
            )
            val settledItems = settledPayload.items
            assertEquals(1, settledItems.size)
            assertEquals(2002L, settledItems[0].proposalId)
            assertTrue(settledItems[0].settled)

            val openResponse = client.get("/api/redemptions") {
                parameter("settled", "false")
            }
            assertEquals(HttpStatusCode.OK, openResponse.status)
            val openPayload = json.decodeFromString<PaginatedResponse<RedemptionEventDto>>(
                openResponse.bodyAsText(),
            )
            val openItems = openPayload.items
            assertEquals(2, openItems.size)
            assertEquals(listOf(2003L, 2001L), openItems.map { it.proposalId })
            assertTrue(openItems.all { !it.settled })
        }
    }

    @Test
    fun `redemptions route includes partial netting information with remaining amount settled`() {
        seedPartialNettingRedemptionRows()

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/redemptions")
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.decodeFromString<PaginatedResponse<RedemptionEventDto>>(
                response.bodyAsText(),
            )
            assertEquals(1L, payload.total)
            assertEquals(1, payload.items.size)

            val actual = payload.items[0]
            val expected = RedemptionEventDto(
                id = actual.id,
                investor = investorPartialNetting.toBase58(),
                proposalId = 3004L,
                batchSnapshotId = null,
                vtokenAmountRaw = 80_000L,
                usdcExpectedRaw = 6_900L,
                settledVtokensBurnedRaw = 60_000L,
                settledUsdcPaidRaw = 5_150L,
                settledVtokenPriceRaw = 86L,
                redemptionSettledExitFeeRaw = 50L,
                createdActivityId = "21",
                settledActivityId = "23",
                createdSignature = "sig-partial-redemption-created",
                settledSignature = "sig-partial-redemption-settled",
                cancelledActivityId = null,
                onChainCreatedTimestamp = actual.onChainCreatedTimestamp, // effectively do not compare timestamps
                onChainSettledTimestamp = actual.onChainSettledTimestamp,
                onChainCancelledTimestamp = null,
                indexerCreatedTimestamp = actual.indexerCreatedTimestamp,
                indexerSettledTimestamp = actual.indexerSettledTimestamp,
                indexerCancelledTimestamp = null,
                nettedVtokensRaw = 20_000L,
                remainingVtokensRaw = 0L,
                settled = true,
            )
            assertEquals(expected, actual)
        }
    }

    private fun seedRedemptionRows() {
        val now = OffsetDateTime.parse("2026-06-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.transaction { configuration ->
            val tx = DSL.using(configuration)
            tx.deleteFrom(NETTING_REDEMPTION_AGGREGATE).execute()
            tx.deleteFrom(REDEMPTION_EVENT).execute()
            tx.deleteFrom(RAW_TRANSACTION).execute()
            insertRedemptionRawTransactions(tx)
            insertRedemptionEvents(tx, now)
        }
    }

    private fun seedPartialNettingRedemptionRows() {
        val now = OffsetDateTime.parse("2026-06-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.transaction { configuration ->
            val tx = DSL.using(configuration)
            tx.deleteFrom(NETTING_REDEMPTION_AGGREGATE).execute()
            tx.deleteFrom(REDEMPTION_EVENT).execute()
            tx.deleteFrom(RAW_TRANSACTION).execute()
            insertPartialNettingRedemptionTransactions(tx)
            insertPartialNettingRedemption(tx, now)
            insertPartialNettingRedemptionAggregate(tx, now)
        }
    }

    private fun insertPartialNettingRedemptionTransactions(tx: org.jooq.DSLContext) {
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
            .values(21L, "sig-partial-redemption-created", 301L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(22L, "sig-partial-redemption-matched", 302L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(23L, "sig-partial-redemption-settled", 303L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .execute()
    }

    private fun insertPartialNettingRedemption(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        tx.insertInto(REDEMPTION_EVENT)
            .columns(
                REDEMPTION_EVENT.VAULT,
                REDEMPTION_EVENT.INVESTOR,
                REDEMPTION_EVENT.PROPOSAL_ID,
                REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW,
                REDEMPTION_EVENT.USDC_EXPECTED_RAW,
                REDEMPTION_EVENT.CREATED_ACTIVITY_ID,
                REDEMPTION_EVENT.CREATED_SIGNATURE,
                REDEMPTION_EVENT.CREATED_SLOT,
                REDEMPTION_EVENT.ON_CHAIN_CREATED_TIMESTAMP,
                REDEMPTION_EVENT.INDEXER_CREATED_TIMESTAMP,
                REDEMPTION_EVENT.SETTLED_ACTIVITY_ID,
                REDEMPTION_EVENT.SETTLED_SIGNATURE,
                REDEMPTION_EVENT.SETTLED_SLOT,
                REDEMPTION_EVENT.ON_CHAIN_SETTLED_TIMESTAMP,
                REDEMPTION_EVENT.INDEXER_SETTLED_TIMESTAMP,
                REDEMPTION_EVENT.SETTLED_VTOKENS_BURNED_RAW,
                REDEMPTION_EVENT.SETTLED_USDC_PAID_RAW,
                REDEMPTION_EVENT.SETTLED_VTOKEN_PRICE_RAW,
                REDEMPTION_EVENT.REDEMPTION_SETTLED_EXIT_FEE_RAW,
                REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID,
                REDEMPTION_EVENT.CANCELLED_SIGNATURE,
                REDEMPTION_EVENT.CANCELLED_SLOT,
                REDEMPTION_EVENT.ON_CHAIN_CANCELLED_TIMESTAMP,
                REDEMPTION_EVENT.INDEXER_CANCELLED_TIMESTAMP,
                REDEMPTION_EVENT.BATCH_SNAPSHOT_ID,
            )
            .values(
                vault, investorPartialNetting, 3004L, 80_000L, 6_900L,
                21L, "sig-partial-redemption-created", 301L, now.minusDays(2), now.minusDays(2),
                23L, "sig-partial-redemption-settled", 303L, now.minusDays(1), now.minusDays(1),
                60_000L, 5_150L, 86L, 50L,
                null, null, null, null, null,
                null,
            )
            .execute()
    }

    private fun insertPartialNettingRedemptionAggregate(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        tx.insertInto(NETTING_REDEMPTION_AGGREGATE)
            .columns(
                NETTING_REDEMPTION_AGGREGATE.VAULT,
                NETTING_REDEMPTION_AGGREGATE.REDEEMER,
                NETTING_REDEMPTION_AGGREGATE.REDEMPTION_PROPOSAL_ID,
                NETTING_REDEMPTION_AGGREGATE.NETTED_VTOKENS_RAW,
                NETTING_REDEMPTION_AGGREGATE.INDEXER_UPDATED_AT,
            )
            .values(vault, investorPartialNetting, 3004L, 20_000L, now.minusDays(1))
            .execute()
    }

    private fun insertRedemptionRawTransactions(tx: org.jooq.DSLContext) {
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
            .values(11L, "sig-redemption-created", 201L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(12L, "sig-redemption-settled-created", 202L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(13L, "sig-redemption-settled", 203L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(14L, "sig-redemption-cancelled-created", 204L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(15L, "sig-redemption-cancelled", 205L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .execute()
    }

    private fun insertRedemptionEvents(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        tx.insertInto(REDEMPTION_EVENT)
            .columns(
                REDEMPTION_EVENT.VAULT,
                REDEMPTION_EVENT.INVESTOR,
                REDEMPTION_EVENT.PROPOSAL_ID,
                REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW,
                REDEMPTION_EVENT.USDC_EXPECTED_RAW,
                REDEMPTION_EVENT.CREATED_ACTIVITY_ID,
                REDEMPTION_EVENT.CREATED_SIGNATURE,
                REDEMPTION_EVENT.CREATED_SLOT,
                REDEMPTION_EVENT.ON_CHAIN_CREATED_TIMESTAMP,
                REDEMPTION_EVENT.INDEXER_CREATED_TIMESTAMP,
                REDEMPTION_EVENT.SETTLED_ACTIVITY_ID,
                REDEMPTION_EVENT.SETTLED_SIGNATURE,
                REDEMPTION_EVENT.SETTLED_SLOT,
                REDEMPTION_EVENT.ON_CHAIN_SETTLED_TIMESTAMP,
                REDEMPTION_EVENT.INDEXER_SETTLED_TIMESTAMP,
                REDEMPTION_EVENT.SETTLED_VTOKENS_BURNED_RAW,
                REDEMPTION_EVENT.SETTLED_USDC_PAID_RAW,
                REDEMPTION_EVENT.SETTLED_VTOKEN_PRICE_RAW,
                REDEMPTION_EVENT.REDEMPTION_SETTLED_EXIT_FEE_RAW,
                REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID,
                REDEMPTION_EVENT.CANCELLED_SIGNATURE,
                REDEMPTION_EVENT.CANCELLED_SLOT,
                REDEMPTION_EVENT.ON_CHAIN_CANCELLED_TIMESTAMP,
                REDEMPTION_EVENT.INDEXER_CANCELLED_TIMESTAMP,
                REDEMPTION_EVENT.BATCH_SNAPSHOT_ID,
            )
            .values(createdRedemptionValues(now))
            .values(settledRedemptionValues(now))
            .values(cancelledRedemptionValues(now))
            .execute()
    }

    private fun createdRedemptionValues(now: OffsetDateTime): List<Any?> = listOf(
        vault, investorCreated, 2001L, 10_000L, 900L,
        11L, "sig-redemption-created", 201L, now.minusDays(3), now.minusDays(3),
        null, null, null, null, null,
        null, null, null, null,
        null, null, null, null, null,
        null,
    )

    private fun settledRedemptionValues(now: OffsetDateTime): List<Any?> = listOf(
        vault, investorSettled, 2002L, 20_000L, 1_800L,
        12L, "sig-redemption-settled-created", 202L, now.minusDays(2), now.minusDays(2),
        13L, "sig-redemption-settled", 203L, now.minusDays(1), now.minusDays(1),
        20_000L, 1_750L, 87L, 50L,
        null, null, null, null, null,
        77L,
    )

    private fun cancelledRedemptionValues(now: OffsetDateTime): List<Any?> = listOf(
        vault, investorCancelled, 2003L, 30_000L, 2_700L,
        14L, "sig-redemption-cancelled-created", 204L, now.minusDays(1), now.minusDays(1),
        null, null, null, null, null,
        null, null, null, null,
        15L, "sig-redemption-cancelled", 205L, now, now,
        88L,
    )
}
