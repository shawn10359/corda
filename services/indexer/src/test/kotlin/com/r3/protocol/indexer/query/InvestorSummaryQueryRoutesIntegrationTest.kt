package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.jooq.tables.DepositEvent.Companion.DEPOSIT_EVENT
import com.r3.protocol.indexer.jooq.tables.RawTransaction.Companion.RAW_TRANSACTION
import com.r3.protocol.indexer.jooq.tables.RedemptionEvent.Companion.REDEMPTION_EVENT
import com.r3.protocol.indexer.support.PostgresExtension
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import org.jooq.JSONB
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import java.time.OffsetDateTime

@ExtendWith(PostgresExtension::class)
class InvestorSummaryQueryRoutesIntegrationTest(private val dataSource: HikariDataSource) {
    private val json = Json {
        encodeDefaults = true
    }
    private val vault = PublicKey.NONE
    private val investorWithRedemptions = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val investorWithDepositOnly = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val investorWithRedemptionOnly = PublicKey.fromBase58Encoded("11111111111111111111111111111114")

    @Test
    fun `investor summary includes settled and pending redemption totals`() {
        seedInvestorSummaryRows()

        testApplication {
            installQueryApi(dataSource, json)

            val response = client.get("/api/investors/summary")
            assertEquals(HttpStatusCode.OK, response.status)
            assertJsonResponseContentType(response.contentType())

            val payload = json.decodeFromString<CountedItemsResponse<InvestorSummaryDto>>(response.bodyAsText())
            assertEquals(3, payload.count)

            val investor = payload.items.single { it.investor == investorWithRedemptions.toBase58() }
            assertEquals(200_000L, investor.totalInvestedRaw)
            assertEquals(0L, investor.pendingDepositsRaw)
            assertEquals(200_000L, investor.totalSettledDepositRaw)
            assertEquals(199_000L, investor.totalMintedVtokensRaw)
            assertEquals(125_000L, investor.totalRedemptionRequestedRaw)
            assertEquals(25_000L, investor.pendingRedemptionRaw)
            assertEquals(99_500L, investor.totalRedeemedRaw)

            val depositOnly = payload.items.single { it.investor == investorWithDepositOnly.toBase58() }
            assertEquals(100_000L, depositOnly.totalInvestedRaw)
            assertEquals(0L, depositOnly.totalRedemptionRequestedRaw)
            assertEquals(0L, depositOnly.pendingRedemptionRaw)
            assertEquals(0L, depositOnly.totalRedeemedRaw)

            val redemptionOnly = payload.items.single { it.investor == investorWithRedemptionOnly.toBase58() }
            assertEquals(0L, redemptionOnly.totalInvestedRaw)
            assertEquals(0L, redemptionOnly.pendingDepositsRaw)
            assertEquals(0L, redemptionOnly.totalSettledDepositRaw)
            assertEquals(0L, redemptionOnly.totalMintedVtokensRaw)
            assertEquals(40_000L, redemptionOnly.totalRedemptionRequestedRaw)
            assertEquals(0L, redemptionOnly.pendingRedemptionRaw)
            assertEquals(39_800L, redemptionOnly.totalRedeemedRaw)
        }
    }

    private fun seedInvestorSummaryRows() {
        val now = OffsetDateTime.parse("2026-07-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.transaction { configuration ->
            val tx = DSL.using(configuration)
            tx.deleteFrom(REDEMPTION_EVENT).execute()
            tx.deleteFrom(DEPOSIT_EVENT).execute()
            tx.deleteFrom(RAW_TRANSACTION).execute()
            insertRawTransactions(tx)
            insertDepositEvents(tx, now)
            insertRedemptionEvents(tx, now)
        }
    }

    private fun insertRawTransactions(tx: org.jooq.DSLContext) {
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
            .values(1L, "summary-deposit-a-created", 101L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(2L, "summary-deposit-a-settled", 102L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(3L, "summary-deposit-b-created", 103L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(4L, "summary-deposit-b-settled", 104L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(5L, "summary-redemption-settled-created", 105L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(6L, "summary-redemption-settled", 106L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(7L, "summary-redemption-pending-created", 107L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(8L, "summary-redemption-cancelled-created", 108L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(9L, "summary-redemption-cancelled", 109L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(10L, "summary-deposit-rejected-created", 110L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(11L, "summary-deposit-rejected", 111L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(12L, "summary-redemption-only-created", 112L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
            .values(13L, "summary-redemption-only-settled", 113L, 1L, byteArrayOf(), JSONB.valueOf("{}"), true)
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
            .values(
                vault, investorWithRedemptions, 1001L, 1L, "summary-deposit-a-created", 101L, 200_000L,
                now.minusDays(2), now.minusDays(2),
                2L, "summary-deposit-a-settled", 102L, 199_000L, 1_000L, now.minusDays(1), now.minusDays(1),
                null, null, null, null,
            )
            .values(
                vault, investorWithDepositOnly, 1002L, 3L, "summary-deposit-b-created", 103L, 100_000L,
                now.minusDays(2), now.minusDays(2),
                4L, "summary-deposit-b-settled", 104L, 99_500L, 500L, now.minusDays(1), now.minusDays(1),
                null, null, null, null,
            )
            .values(
                vault, investorWithRedemptions, 1003L, 10L, "summary-deposit-rejected-created", 110L, 50_000L,
                now.minusDays(2), now.minusDays(2),
                null, null, null, null, null, null, null,
                11L, 111L, now.minusDays(1), now.minusDays(1),
            )
            .execute()
    }

    private fun insertRedemptionEvents(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        insertSettledAndPendingRedemptions(tx, now)
        insertCancelledAndRedemptionOnlyEvents(tx, now)
    }

    private fun redemptionInsert(tx: org.jooq.DSLContext) = tx.insertInto(REDEMPTION_EVENT)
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

    private fun insertSettledAndPendingRedemptions(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        redemptionInsert(tx)
            .values(
                vault, investorWithRedemptions, 2001L, 100_000L, 100_000L,
                5L, "summary-redemption-settled-created", 105L, now.minusHours(6), now.minusHours(6),
                6L, "summary-redemption-settled", 106L, now.minusHours(5), now.minusHours(5),
                100_000L, 99_500L, 1_000_000L, 500L,
                null, null, null, null, null,
                null,
            )
            .values(
                vault, investorWithRedemptions, 2002L, 25_000L, 25_000L,
                7L, "summary-redemption-pending-created", 107L, now.minusHours(4), now.minusHours(4),
                null, null, null, null, null,
                null, null, null, null,
                null, null, null, null, null,
                null,
            )
            .execute()
    }

    private fun insertCancelledAndRedemptionOnlyEvents(tx: org.jooq.DSLContext, now: OffsetDateTime) {
        redemptionInsert(tx)
            .values(
                vault, investorWithRedemptions, 2003L, 30_000L, 30_000L,
                8L, "summary-redemption-cancelled-created", 108L, now.minusHours(3), now.minusHours(3),
                null, null, null, null, null,
                null, null, null, null,
                9L, "summary-redemption-cancelled", 109L, now.minusHours(2), now.minusHours(2),
                null,
            )
            .values(
                vault, investorWithRedemptionOnly, 2004L, 40_000L, 40_000L,
                12L, "summary-redemption-only-created", 112L, now.minusHours(8), now.minusHours(8),
                13L, "summary-redemption-only-settled", 113L, now.minusHours(7), now.minusHours(7),
                40_000L, 39_800L, 1_000_000L, 200L,
                null, null, null, null, null,
                null,
            )
            .execute()
    }
}
