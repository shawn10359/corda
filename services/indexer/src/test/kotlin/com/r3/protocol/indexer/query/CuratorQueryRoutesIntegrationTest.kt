package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.jooq.tables.CuratorBatchSnapshotMembers.Companion.CURATOR_BATCH_SNAPSHOT_MEMBERS
import com.r3.protocol.indexer.jooq.tables.CuratorProposalState.Companion.CURATOR_PROPOSAL_STATE
import com.r3.protocol.indexer.jooq.tables.records.CuratorBatchSnapshotMembersRecord
import com.r3.protocol.indexer.jooq.tables.records.CuratorProposalStateRecord
import com.r3.protocol.indexer.support.PostgresExtension
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.request.get
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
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
class CuratorQueryRoutesIntegrationTest(private val dataSource: HikariDataSource) {
    private val json = Json { ignoreUnknownKeys = true }

    companion object {
        private val testPubkeys = mapOf(
            1L to "11111111111111111111111111111111",
            2L to "11111111111111111111111111111112",
            77L to "11111111111111111111111111111177",
            88L to "11111111111111111111111111111188",
            101L to "111111111111111111111111111111a1",
            102L to "111111111111111111111111111111a2",
            103L to "111111111111111111111111111111a3",
            201L to "111111111111111111111111111111b1",
            202L to "111111111111111111111111111111b2",
            204L to "111111111111111111111111111111b4",
            1001L to "111111111111111111111111111111c1",
            1002L to "111111111111111111111111111111c2",
            1003L to "111111111111111111111111111111c3",
            2001L to "111111111111111111111111111111d1",
            2002L to "111111111111111111111111111111d2",
            2004L to "111111111111111111111111111111d4",
        )
    }

    private fun testPubkey(id: Long): PublicKey {
        val base58 = testPubkeys[id] ?: error("Missing test pubkey for ID: $id")
        return PublicKey.fromBase58Encoded(base58)
    }

    @Test
    fun `curator proposals route returns paginated proposal states with filters`() {
        seedCuratorProposalStates()

        testApplication {
            installQueryApi(dataSource, json)

            val allResponse = client.get("/api/curator/proposals")
            assertEquals(HttpStatusCode.OK, allResponse.status)
            val allPayload = json.parseToJsonElement(allResponse.bodyAsText()) as JsonObject
            assertEquals(3L, allPayload.long("total"))
            assertEquals(20, allPayload.int("limit"))
            assertEquals(0, allPayload.int("offset"))
            val allItems = allPayload.array("items")
            assertEquals(3, allItems.size)
            assertEquals(
                listOf(
                    "111111111111111111111111111111c3",
                    "111111111111111111111111111111c2",
                    "111111111111111111111111111111c1"
                ),
                allItems.map { it.obj().string("proposal_account") }
            )
            assertEquals(listOf("SETTLED", "OFFRAMPED", "PENDING"), allItems.map { it.obj().string("status") })

            val settledResponse = client.get("/api/curator/proposals") {
                parameter("status", "settled")
            }
            assertEquals(HttpStatusCode.OK, settledResponse.status)
            val settledItems = (json.parseToJsonElement(settledResponse.bodyAsText()) as JsonObject).array("items")
            assertEquals(1, settledItems.size)
            assertEquals("111111111111111111111111111111c3", settledItems.single().obj().string("proposal_account"))
            assertEquals("SETTLED", settledItems.single().obj().string("status"))

            val depositResponse = client.get("/api/curator/proposals") {
                parameter("proposalType", "deposit")
            }
            assertEquals(HttpStatusCode.OK, depositResponse.status)
            val depositItems = (json.parseToJsonElement(depositResponse.bodyAsText()) as JsonObject).array("items")
            assertEquals(2, depositItems.size)
            assertEquals(listOf("DEPOSIT", "DEPOSIT"), depositItems.map { it.obj().string("proposal_type") })

            val investorResponse = client.get("/api/curator/proposals") {
                parameter("investor", "111111111111111111111111111111a2")
            }
            assertEquals(HttpStatusCode.OK, investorResponse.status)
            val investorItems = (json.parseToJsonElement(investorResponse.bodyAsText()) as JsonObject).array("items")
            assertEquals(1, investorItems.size)
            assertEquals("111111111111111111111111111111a2", investorItems.single().obj().string("investor"))
        }
    }

    @Test
    fun `curator batch snapshot members route returns paginated rows for a batch id`() {
        seedCuratorBatchSnapshotMembers()

        testApplication {
            installQueryApi(dataSource, json)

            val missingBatchIdResponse = client.get("/api/curator/batch-snapshot-members")
            assertEquals(HttpStatusCode.BadRequest, missingBatchIdResponse.status)

            val response = client.get("/api/curator/batch-snapshot-members") {
                parameter("batchSnapshotId", "77")
            }
            assertEquals(HttpStatusCode.OK, response.status)

            val payload = json.parseToJsonElement(response.bodyAsText()) as JsonObject
            assertEquals(2L, payload.long("total"))
            assertEquals(20, payload.int("limit"))
            assertEquals(0, payload.int("offset"))

            val items = payload.array("items")
            assertEquals(2, items.size)
            assertEquals(
                listOf("111111111111111111111111111111d1", "111111111111111111111111111111d2"),
                items.map { it.obj().string("proposal_account") }
            )
            assertEquals(listOf("DEPOSIT", "DEPOSIT"), items.map { it.obj().string("proposal_type") })

            val otherBatchResponse = client.get("/api/curator/batch-snapshot-members") {
                parameter("batchSnapshotId", "88")
            }
            assertEquals(HttpStatusCode.OK, otherBatchResponse.status)
            val otherItems = (json.parseToJsonElement(otherBatchResponse.bodyAsText()) as JsonObject).array("items")
            assertEquals(1, otherItems.size)
            assertEquals("111111111111111111111111111111d4", otherItems.single().obj().string("proposal_account"))
        }
    }

    @Suppress("LongMethod")
    private fun seedCuratorProposalStates() {
        val now = OffsetDateTime.parse("2026-06-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.deleteFrom(CURATOR_BATCH_SNAPSHOT_MEMBERS).execute()
        db.deleteFrom(CURATOR_PROPOSAL_STATE).execute()
        insertCuratorProposalState(db) {
            id = 1L
            vault = testPubkey(1)
            proposalType = "DEPOSIT"
            proposalAccount = testPubkey(1001)
            proposalId = 3001L
            investor = testPubkey(101)
            status = "PENDING"
            createdActivityId = 901L
            createdSignature = "sig-created-1"
            createdSlot = 1001L
            onChainCreatedTimestamp = now.minusDays(3)
            depositUsdcAmountRaw = 1_000L
            indexerCreatedAt = now.minusDays(3)
            indexerUpdatedAt = now.minusDays(3)
        }

        insertCuratorProposalState(db) {
            id = 2L
            vault = testPubkey(1)
            proposalType = "DEPOSIT"
            proposalAccount = testPubkey(1002)
            proposalId = 3002L
            investor = testPubkey(102)
            status = "OFFRAMPED"
            createdActivityId = 902L
            createdSignature = "sig-created-2"
            createdSlot = 1002L
            onChainCreatedTimestamp = now.minusDays(2)
            depositUsdcAmountRaw = 2_000L
            indexerCreatedAt = now.minusDays(2)
            indexerUpdatedAt = now.minusDays(2)
            offrampedActivityId = 903L
            offrampedSignature = "sig-offramped-2"
            offrampedSlot = 1003L
            onChainOfframpedTimestamp = now.minusDays(1)
            offrampedUsdcRaw = 2_000L
            indexerOfframpedAt = now.minusDays(1)
        }

        insertCuratorProposalState(db) {
            id = 3L
            vault = testPubkey(1)
            proposalType = "REDEMPTION"
            proposalAccount = testPubkey(1003)
            proposalId = 3003L
            investor = testPubkey(103)
            status = "SETTLED"
            createdActivityId = 904L
            createdSignature = "sig-created-3"
            createdSlot = 1004L
            onChainCreatedTimestamp = now.minusDays(4)
            indexerCreatedAt = now.minusDays(4)
            indexerUpdatedAt = now
            settledActivityId = 905L
            settledSignature = "sig-settled-3"
            settledSlot = 1005L
            onChainSettlementTimestamp = now.minusHours(1)
            settledUsdcRaw = 1_750L
            settledVtokensBurnedRaw = 20_000L
            settledUsdcPaidRaw = 1_750L
            settledVtokenPriceRaw = 87L
            redemptionExitFeeRaw = 50L
            redemptionVtokenAmountRaw = 20_000L
            redemptionExpectedUsdcRaw = 1_800L
            usdcTxSignature = "sig-settled-3"
            indexerSettledAt = now.minusHours(1)
        }
    }

    @Suppress("LongMethod")
    private fun seedCuratorBatchSnapshotMembers() {
        val now = OffsetDateTime.parse("2026-06-08T12:00:00Z")
        val db = DSL.using(dataSource, SQLDialect.POSTGRES)
        db.deleteFrom(CURATOR_BATCH_SNAPSHOT_MEMBERS).execute()
        db.deleteFrom(CURATOR_PROPOSAL_STATE).execute()
        insertCuratorProposalState(db) {
            id = 9901L
            vault = testPubkey(2)
            proposalType = "DEPOSIT"
            proposalAccount = testPubkey(2001)
            proposalId = 4101L
            investor = testPubkey(201)
            status = "PENDING"
            createdActivityId = 9901L
            createdSignature = "sig-created-proposal-a"
            createdSlot = 9001L
            onChainCreatedTimestamp = now.minusDays(3)
            depositUsdcAmountRaw = 1_000L
            indexerCreatedAt = now.minusDays(3)
            indexerUpdatedAt = now.minusDays(3)
        }

        insertCuratorProposalState(db) {
            id = 9902L
            vault = testPubkey(2)
            proposalType = "DEPOSIT"
            proposalAccount = testPubkey(2002)
            proposalId = 4102L
            investor = testPubkey(202)
            status = "OFFRAMPED"
            createdActivityId = 9902L
            createdSignature = "sig-created-proposal-b"
            createdSlot = 9002L
            onChainCreatedTimestamp = now.minusDays(2)
            depositUsdcAmountRaw = 2_000L
            indexerCreatedAt = now.minusDays(2)
            indexerUpdatedAt = now.minusDays(2)
            offrampedActivityId = 9903L
            offrampedSignature = "sig-offramped-proposal-b"
            offrampedSlot = 9003L
            onChainOfframpedTimestamp = now.minusDays(1)
            offrampedUsdcRaw = 2_000L
            indexerOfframpedAt = now.minusDays(1)
        }

        insertCuratorProposalState(db) {
            id = 9904L
            vault = testPubkey(2)
            proposalType = "REDEMPTION"
            proposalAccount = testPubkey(2004)
            proposalId = 5101L
            investor = testPubkey(204)
            status = "SETTLED"
            createdActivityId = 9904L
            createdSignature = "sig-created-proposal-c"
            createdSlot = 9004L
            onChainCreatedTimestamp = now.minusDays(4)
            indexerCreatedAt = now.minusDays(4)
            indexerUpdatedAt = now
            settledActivityId = 9905L
            settledSignature = "sig-settled-proposal-c"
            settledSlot = 9005L
            onChainSettlementTimestamp = now.minusHours(1)
            settledUsdcRaw = 2_700L
            settledVtokensBurnedRaw = 30_000L
            settledUsdcPaidRaw = 2_700L
            settledVtokenPriceRaw = 90L
            redemptionExitFeeRaw = 55L
            redemptionVtokenAmountRaw = 30_000L
            redemptionExpectedUsdcRaw = 2_800L
            usdcTxSignature = "sig-settled-proposal-c"
            indexerSettledAt = now.minusHours(1)
        }

        insertCuratorBatchSnapshotMember(db) {
            id = 1L
            vault = testPubkey(2)
            batchSnapshotId = 77L
            batchSnapshotAccount = testPubkey(77)
            proposalAccount = testPubkey(2001)
            proposalType = "DEPOSIT"
            proposalId = 4101L
            investor = testPubkey(201)
            amountRaw = 1_000L
            batchCreatedAt = now.minusDays(2)
            batchSealedAt = now.minusDays(1)
            batchFinalizedAt = now
        }

        insertCuratorBatchSnapshotMember(db) {
            id = 2L
            vault = testPubkey(2)
            batchSnapshotId = 77L
            batchSnapshotAccount = testPubkey(77)
            proposalAccount = testPubkey(2002)
            proposalType = "DEPOSIT"
            proposalId = 4102L
            investor = testPubkey(202)
            amountRaw = 2_000L
            batchCreatedAt = now.minusDays(2)
            batchSealedAt = now.minusDays(1)
            batchFinalizedAt = now
        }

        insertCuratorBatchSnapshotMember(db) {
            id = 3L
            vault = testPubkey(2)
            batchSnapshotId = 88L
            batchSnapshotAccount = testPubkey(88)
            proposalAccount = testPubkey(2004)
            proposalType = "REDEMPTION"
            proposalId = 5101L
            investor = testPubkey(204)
            expectedAmountRaw = 3_000L
            batchCreatedAt = now.minusDays(2)
            batchSealedAt = now.minusDays(1)
            batchFinalizedAt = now
        }
    }

    private fun insertCuratorProposalState(db: org.jooq.DSLContext, block: CuratorProposalStateRecord.() -> Unit) {
        db.newRecord(CURATOR_PROPOSAL_STATE).apply(block).insert()
    }

    private fun insertCuratorBatchSnapshotMember(
        db: org.jooq.DSLContext,
        block: CuratorBatchSnapshotMembersRecord.() -> Unit,
    ) {
        db.newRecord(CURATOR_BATCH_SNAPSHOT_MEMBERS).apply(block).insert()
    }
}
