package com.r3.protocol.indexer.derive.handlers.emergency

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.EmergencyStopEngaged
import com.r3.protocol.indexer.idl.vault.events.EmergencyStopLifted
import com.r3.protocol.indexer.idl.vault.events.VaultPaused
import com.r3.protocol.indexer.idl.vault.events.VaultResumed
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey

class VaultEmergencyDeriveHandlerTest {
    private val vault = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val engager = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val lifter = PublicKey.fromBase58Encoded("11111111111111111111111111111114")

    @Test
    fun `handler processes vault paused event correctly`() {
        val store = RecordingStore()
        val handler = VaultEmergencyDeriveHandler(store)

        val event = VaultPaused(vault, true, false, 1700000000L)
        val transaction = transaction(
            id = 1L,
            signature = "pause-sig-1",
            slot = 100L,
            events = listOf(event),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(1, store.received.size)
        val received = store.received[0]
        assertEquals("pause-sig-1", received.signature)
        assertEquals(100L, received.slot)
        assertEquals(vault, received.vault)
        assertEquals(true, received.deposits)
        assertEquals(false, received.redemptions)
        assertEquals(null, received.engagedBy)
        assertEquals(null, received.liftedBy)
    }

    @Test
    fun `handler processes vault resumed event correctly`() {
        val store = RecordingStore()
        val handler = VaultEmergencyDeriveHandler(store)

        val event = VaultResumed(vault, false, true, 1700000100L)
        val transaction = transaction(
            id = 2L,
            signature = "resume-sig-1",
            slot = 101L,
            events = listOf(event),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(1, store.received.size)
        val received = store.received[0]
        assertEquals("resume-sig-1", received.signature)
        assertEquals(101L, received.slot)
        assertEquals(vault, received.vault)
        assertEquals(false, received.deposits)
        assertEquals(true, received.redemptions)
        assertEquals(null, received.engagedBy)
        assertEquals(null, received.liftedBy)
    }

    @Test
    fun `handler processes emergency stop engaged event correctly`() {
        val store = RecordingStore()
        val handler = VaultEmergencyDeriveHandler(store)

        val event = EmergencyStopEngaged(vault, engager, 1700000200L)
        val transaction = transaction(
            id = 3L,
            signature = "engaged-sig-1",
            slot = 102L,
            events = listOf(event),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(1, store.received.size)
        val received = store.received[0]
        assertEquals("engaged-sig-1", received.signature)
        assertEquals(102L, received.slot)
        assertEquals(vault, received.vault)
        assertEquals(null, received.deposits)
        assertEquals(null, received.redemptions)
        assertEquals(engager, received.engagedBy)
        assertEquals(null, received.liftedBy)
    }

    @Test
    fun `handler processes emergency stop lifted event correctly`() {
        val store = RecordingStore()
        val handler = VaultEmergencyDeriveHandler(store)

        val event = EmergencyStopLifted(vault, lifter, 1700000300L)
        val transaction = transaction(
            id = 4L,
            signature = "lifted-sig-1",
            slot = 103L,
            events = listOf(event),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(1, store.received.size)
        val received = store.received[0]
        assertEquals("lifted-sig-1", received.signature)
        assertEquals(103L, received.slot)
        assertEquals(vault, received.vault)
        assertEquals(null, received.deposits)
        assertEquals(null, received.redemptions)
        assertEquals(null, received.engagedBy)
        assertEquals(lifter, received.liftedBy)
    }

    @Test
    fun `handler processes multiple events in single transaction`() {
        val store = RecordingStore()
        val handler = VaultEmergencyDeriveHandler(store)

        val transaction = transaction(
            id = 5L,
            signature = "multi-sig-1",
            slot = 104L,
            events = listOf(
                VaultPaused(vault, true, true, 1700000400L),
                EmergencyStopEngaged(vault, engager, 1700000410L),
                EmergencyStopLifted(vault, lifter, 1700000420L),
            ),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(3, store.received.size)
        assertEquals(
            listOf("VaultPaused", "EmergencyStopEngaged", "EmergencyStopLifted"),
            store.received.map { it.eventType },
        )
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

    private class RecordingStore : VaultEmergencyEventStore {
        data class ReceivedEvent(
            val signature: String,
            val slot: Long,
            val vault: PublicKey,
            val deposits: Boolean?,
            val redemptions: Boolean?,
            val engagedBy: PublicKey?,
            val liftedBy: PublicKey?,
            val eventType: String,
        )

        val received = mutableListOf<ReceivedEvent>()

        override fun insert(
            activityId: Long,
            signature: String,
            slot: Long,
            vault: PublicKey,
            eventType: String,
            deposits: Boolean?,
            redemptions: Boolean?,
            engagedBy: PublicKey?,
            liftedBy: PublicKey?,
            timestamp: Long,
            tx: DSLContext,
        ) {
            received += ReceivedEvent(
                signature = signature,
                slot = slot,
                vault = vault,
                deposits = deposits,
                redemptions = redemptions,
                engagedBy = engagedBy,
                liftedBy = liftedBy,
                eventType = eventType,
            )
        }
    }

    private val dummyDslContext = DSL.using(SQLDialect.POSTGRES)
}
