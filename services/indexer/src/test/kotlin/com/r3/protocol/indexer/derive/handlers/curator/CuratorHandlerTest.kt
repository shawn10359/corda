package com.r3.protocol.indexer.derive.handlers.curator

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToDepositSnapshot
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToRedemptionSnapshot
import com.r3.protocol.indexer.idl.vault.events.RedemptionCreated
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey
import software.sava.core.accounts.meta.AccountMeta
import software.sava.core.tx.Instruction
import software.sava.core.tx.Transaction as SavaTransaction

// Tests for [CuratorHandler] that verify event iteration and account indexing logic.
class CuratorHandlerTest {
    private val vaultProgramId = key(90)

    @Test
    fun `handles multiple deposit snapshot events with correct account indexing`() {
        val capturedAccounts = mutableListOf<String>()
        val store = mockk<CuratorProposalStateStore>(relaxed = true)
        every { store.linkDepositBatch(any(), any(), any(), any(), any(), any(), any(), any()) } answers {
            capturedAccounts += thirdArg<PublicKey>().toBase58()
        }

        val handler = CuratorHandler(store, vaultProgramId)
        val transaction = transaction(
            id = 1L,
            signature = "sig-1",
            slot = 42L,
            order = 7L,
            programSeed = 8,
            instructionAccountSeeds = listOf(2, 3, 4, 5, 6, 7),
            events = listOf(
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 11L, 100L, 1_700_000_000L),
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 12L, 120L, 1_700_000_001L),
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 13L, 130L, 1_700_000_002L),
            ),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(3, capturedAccounts.size, "expected 3 linkDepositBatch calls")
        assertEquals(key(5).toBase58(), capturedAccounts[0], "Event 0 uses account at index 3 (3 + 0)")
        assertEquals(key(6).toBase58(), capturedAccounts[1], "Event 1 uses account at index 4")
        assertEquals(key(7).toBase58(), capturedAccounts[2], "Event 2 uses account at index 5")
    }

    @Test
    fun `handles multiple redemption snapshot events with correct account indexing`() {
        val capturedAccounts = mutableListOf<String>()
        val store = mockk<CuratorProposalStateStore>(relaxed = true)
        every { store.linkRedemptionBatch(any(), any(), any(), any(), any(), any(), any(), any()) } answers {
            capturedAccounts += thirdArg<PublicKey>().toBase58()
        }

        val handler = CuratorHandler(store, vaultProgramId)
        val transaction = transaction(
            id = 2L,
            signature = "sig-2",
            slot = 43L,
            order = 8L,
            programSeed = 17,
            instructionAccountSeeds = listOf(12, 13, 14, 15, 16),
            events = listOf(
                ProposalAddedToRedemptionSnapshot(PublicKey.NONE, 10L, 21L, 50L, 1_700_000_003L),
                ProposalAddedToRedemptionSnapshot(PublicKey.NONE, 10L, 22L, 60L, 1_700_000_004L),
            ),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(2, capturedAccounts.size, "expected 2 linkRedemptionBatch calls")
        assertEquals(key(15).toBase58(), capturedAccounts[0])
        assertEquals(key(16).toBase58(), capturedAccounts[1])
    }

    @Test
    fun `independently tracks snapshot event indices for deposits and redemptions`() {
        val capturedAccounts = mutableListOf<String>()
        val store = mockk<CuratorProposalStateStore>(relaxed = true)
        every { store.linkDepositBatch(any(), any(), any(), any(), any(), any(), any(), any()) } answers {
            capturedAccounts += thirdArg<PublicKey>().toBase58()
        }

        val handler = CuratorHandler(store, vaultProgramId)
        val transaction = transaction(
            id = 3L,
            signature = "sig-3",
            slot = 44L,
            order = 9L,
            programSeed = 28,
            instructionAccountSeeds = listOf(22, 23, 24, 25, 26, 27),
            events = listOf(
                DepositCreated(PublicKey.NONE, PublicKey.NONE, 11L, 100L, 1_700_000_005L),
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 31L, 100L, 1_700_000_006L),
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 32L, 110L, 1_700_000_007L),
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 33L, 120L, 1_700_000_008L),
            ),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(3, capturedAccounts.size, "expected 3 deposit snapshot calls")
        assertEquals(key(25).toBase58(), capturedAccounts[0], "event 0 uses index 3")
        assertEquals(key(26).toBase58(), capturedAccounts[1], "event 1 uses index 4")
        assertEquals(key(27).toBase58(), capturedAccounts[2], "event 2 uses index 5")
    }

    @Test
    fun `skips events with missing required accounts`() {
        val store = mockk<CuratorProposalStateStore>(relaxed = true)
        val handler = CuratorHandler(store, vaultProgramId)
        val transaction = transaction(
            id = 4L,
            signature = "sig-4",
            slot = 45L,
            order = 10L,
            programSeed = 35,
            instructionAccountSeeds = listOf(32, 33, 34),
            events = listOf(
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 51L, 100L, 1_700_000_009L),
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 52L, 110L, 1_700_000_010L),
                ProposalAddedToDepositSnapshot(PublicKey.NONE, 9L, 53L, 120L, 1_700_000_011L),
            ),
        )

        handler.handle(transaction, dummyDslContext)

        verify(exactly = 0) { store.linkDepositBatch(any(), any(), any(), any(), any(), any(), any(), any()) }
    }

    @Test
    fun `derives created proposal accounts with configured vault program id`() {
        val store = mockk<CuratorProposalStateStore>(relaxed = true)
        val vault = key(41)
        val investor = key(42)
        val proposalId = 91L
        val expectedDeposit = PdaUtils.deriveProposalPda(
            seedPrefix = "investment_proposal",
            vault = vault,
            investor = investor,
            proposalId = proposalId,
            programId = vaultProgramId,
        )
        val expectedRedemption = PdaUtils.deriveProposalPda(
            seedPrefix = "redemption_proposal",
            vault = vault,
            investor = investor,
            proposalId = proposalId,
            programId = vaultProgramId,
        )

        val capturedDeposits = mutableListOf<PublicKey>()
        val capturedRedemptions = mutableListOf<PublicKey>()
        captureCreatedDepositProposals(store, capturedDeposits)
        captureCreatedRedemptionProposals(store, capturedRedemptions)

        val handler = CuratorHandler(store, vaultProgramId)
        handler.handle(
            transaction(
                id = 5L,
                signature = "sig-5",
                slot = 46L,
                order = 11L,
                programSeed = 45,
                instructionAccountSeeds = emptyList(),
                events = listOf(
                    DepositCreated(vault, investor, proposalId, 100L, 1_700_000_012L),
                    RedemptionCreated(vault, investor, proposalId, 80L, 95L, 1_700_000_013L),
                ),
            ),
            dummyDslContext,
        )

        assertEquals(listOf(expectedDeposit), capturedDeposits)
        assertEquals(listOf(expectedRedemption), capturedRedemptions)
    }

    private fun captureCreatedDepositProposals(
        store: CuratorProposalStateStore,
        capturedDeposits: MutableList<PublicKey>,
    ) {
        every {
            store.insertDepositCreated(
                proposalAccount = any(),
                tx = any(),
                activityId = any(),
                signature = any(),
                slot = any(),
                vault = any(),
                proposalId = any(),
                investor = any(),
                timestamp = any(),
                usdcAmountRaw = any(),
            )
        } answers {
            capturedDeposits += arg<PublicKey>(5)
        }
    }

    private fun captureCreatedRedemptionProposals(
        store: CuratorProposalStateStore,
        capturedRedemptions: MutableList<PublicKey>,
    ) {
        every {
            store.insertRedemptionCreated(
                proposalAccount = any(),
                tx = any(),
                activityId = any(),
                signature = any(),
                slot = any(),
                vault = any(),
                proposalId = any(),
                investor = any(),
                timestamp = any(),
                vtokenAmountRaw = any(),
                expectedUsdcRaw = any(),
            )
        } answers {
            capturedRedemptions += arg<PublicKey>(5)
        }
    }

    private fun key(seed: Int): PublicKey = PublicKey.createPubKey(ByteArray(32) { seed.toByte() })

    private fun transaction(
        id: Long,
        signature: String,
        slot: Long,
        order: Long,
        programSeed: Int,
        instructionAccountSeeds: List<Int>,
        events: List<VaultEvent>,
    ): Transaction {
        val txData = buildTxData(programSeed, instructionAccountSeeds)
        return Transaction(
            row = RawTransactionRow(id, signature, slot, order, txData, "{}"),
            selectedInstructionIndex = 0,
            events = events,
        )
    }

    private fun buildTxData(programSeed: Int, instructionAccountSeeds: List<Int>): ByteArray {
        val feePayer = AccountMeta.createFeePayer(key(255))
        val programId = key(programSeed)
        val ixAccounts = instructionAccountSeeds.map { AccountMeta.createRead(key(it)) }
        val tx = SavaTransaction.createTx(
            feePayer,
            listOf(Instruction.createInstruction(programId, ixAccounts, byteArrayOf())),
        )
        return tx.serialized()
    }

    private val dummyDslContext = DSL.using(SQLDialect.POSTGRES)
}
