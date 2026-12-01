package com.r3.protocol.indexer.derive.handlers.netting

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.idl.vault.events.DepositRedemptionOffset
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey

class NettingDeriveHandlerTest {
    private val vault = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val depositor = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val redeemer = PublicKey.fromBase58Encoded("11111111111111111111111111111114")

    @Test
    fun `handler ignores deposit event then records later netting event`() {
        val store = RecordingStore()
        val handler = NettingDeriveHandler(store)

        handler.handle(
            transaction(
                id = 1L,
                signature = "sig-deposit-created",
                slot = 100L,
                events = listOf(DepositCreated(vault, depositor, 10L, 4_000_000L, 1_700_000_000L)),
            ),
            dummyDslContext,
        )
        assertTrue(store.received.isEmpty(), "DepositCreated should not be handled by NettingDeriveHandler")

        handler.handle(
            transaction(
                id = 2L,
                signature = "sig-netting-1",
                slot = 101L,
                events = listOf(
                    DepositRedemptionOffset(
                        vault,
                        depositor,
                        redeemer,
                        10L,
                        20L,
                        4_000_000L,
                        4_000_000L,
                        4_000_000L,
                        3_920_000L,
                        3_880_000L,
                        80_000L,
                        40_000L,
                        1_000_000L,
                        false,
                        false,
                        1_700_000_100L,
                    )
                ),
            ),
            dummyDslContext,
        )

        assertEquals(1, store.received.size)
        val recorded = store.received.single()
        assertEquals("sig-netting-1", recorded.signature)
        assertEquals(101L, recorded.slot)
        assertEquals(vault, recorded.vault)
        assertEquals(depositor, recorded.depositor)
        assertEquals(redeemer, recorded.redeemer)
        assertEquals(10L, recorded.depositProposalId)
        assertEquals(20L, recorded.redemptionProposalId)
        assertEquals(4_000_000L, recorded.usdcAmountRaw)
        assertEquals(4_000_000L, recorded.vtokenAmountRaw)
        assertEquals(1_000_000L, recorded.vtokenPriceRaw)
        assertFalse(recorded.depositSettled)
        assertFalse(recorded.redemptionSettled)
        assertEquals(1_700_000_100L, recorded.timestampSeconds)
    }

    private fun transaction(
        id: Long,
        signature: String,
        slot: Long,
        events: List<com.r3.protocol.indexer.idl.vault.events.VaultEvent>,
    ): Transaction {
        return Transaction(
            row = RawTransactionRow(
                id = id,
                signature = signature,
                slot = slot,
                orderInSlot = 0L,
                txData = byteArrayOf(),
                metadataJson = "{}",
            ),
            selectedInstructionIndex = null,
            events = events,
        )
    }

    private class RecordingStore : NettingEventStore {
        data class Received(
            val signature: String,
            val slot: Long,
            val vault: PublicKey,
            val depositor: PublicKey,
            val redeemer: PublicKey,
            val depositProposalId: Long,
            val redemptionProposalId: Long,
            val usdcAmountRaw: Long,
            val vtokenAmountRaw: Long,
            val vtokenPriceRaw: Long,
            val depositSettled: Boolean,
            val redemptionSettled: Boolean,
            val timestampSeconds: Long,
        )

        val received = mutableListOf<Received>()

        override fun upsertMatchedDepositRedemption(
            tx: DSLContext,
            signature: String,
            slot: Long,
            vault: PublicKey,
            depositor: PublicKey,
            redeemer: PublicKey,
            depositProposalId: Long,
            redemptionProposalId: Long,
            usdcAmountRaw: Long,
            vtokenAmountRaw: Long,
            vtokenPriceRaw: Long,
            depositSettled: Boolean,
            redemptionSettled: Boolean,
            timestampSeconds: Long,
        ) {
            received += Received(
                signature = signature,
                slot = slot,
                vault = vault,
                depositor = depositor,
                redeemer = redeemer,
                depositProposalId = depositProposalId,
                redemptionProposalId = redemptionProposalId,
                usdcAmountRaw = usdcAmountRaw,
                vtokenAmountRaw = vtokenAmountRaw,
                vtokenPriceRaw = vtokenPriceRaw,
                depositSettled = depositSettled,
                redemptionSettled = redemptionSettled,
                timestampSeconds = timestampSeconds,
            )
        }
    }

    private val dummyDslContext = DSL.using(SQLDialect.POSTGRES)
}
