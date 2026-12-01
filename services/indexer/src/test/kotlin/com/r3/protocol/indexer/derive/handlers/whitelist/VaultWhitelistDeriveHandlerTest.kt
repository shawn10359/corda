package com.r3.protocol.indexer.derive.handlers.whitelist

import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.VtokenWhitelistAdded
import com.r3.protocol.indexer.idl.vault.events.VtokenWhitelistRemoved
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey

class VaultWhitelistDeriveHandlerTest {
    private val vault = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val alice = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val bob = PublicKey.fromBase58Encoded("11111111111111111111111111111114")
    private val charlie = PublicKey.fromBase58Encoded("11111111111111111111111111111115")

    @Test
    fun `handler processes whitelist added event correctly`() {
        val store = RecordingStore()
        val handler = VaultWhitelistDeriveHandler(store)

        val event = VtokenWhitelistAdded(vault, alice, 1700000000L)
        val transaction = transaction(
            id = 1L,
            signature = "add-sig-1",
            slot = 100L,
            events = listOf(event),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(1, store.received.size)
        val received = store.received[0]
        assertEquals("add-sig-1", received.signature)
        assertEquals(100L, received.slot)
        assertEquals(vault, received.vault)
        assertEquals(alice, received.owner)
        assertEquals("VtokenWhitelistAdded", received.eventType)
    }

    @Test
    fun `handler processes whitelist removed event correctly`() {
        val store = RecordingStore()
        val handler = VaultWhitelistDeriveHandler(store)

        val event = VtokenWhitelistRemoved(vault, bob, 1700000100L)
        val transaction = transaction(
            id = 2L,
            signature = "remove-sig-1",
            slot = 101L,
            events = listOf(event),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(1, store.received.size)
        val received = store.received[0]
        assertEquals("remove-sig-1", received.signature)
        assertEquals(101L, received.slot)
        assertEquals(vault, received.vault)
        assertEquals(bob, received.owner)
        assertEquals("VtokenWhitelistRemoved", received.eventType)
    }

    @Test
    fun `handler processes multiple whitelist events in single transaction`() {
        val store = RecordingStore()
        val handler = VaultWhitelistDeriveHandler(store)

        val transaction = transaction(
            id = 3L,
            signature = "multi-sig-1",
            slot = 102L,
            events = listOf(
                VtokenWhitelistAdded(vault, alice, 1700000200L),
                VtokenWhitelistAdded(vault, bob, 1700000210L),
                VtokenWhitelistRemoved(vault, charlie, 1700000220L),
            ),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(3, store.received.size)
        assertEquals(
            listOf("VtokenWhitelistAdded", "VtokenWhitelistAdded", "VtokenWhitelistRemoved"),
            store.received.map { it.eventType },
        )
        assertEquals(listOf(alice, bob, charlie), store.received.map { it.owner })
        assertEquals("multi-sig-1", store.received[0].signature)
        assertEquals("multi-sig-1", store.received[1].signature)
        assertEquals("multi-sig-1", store.received[2].signature)
    }

    @Test
    fun `handler processes multiple owners in same vault correctly`() {
        val store = RecordingStore()
        val handler = VaultWhitelistDeriveHandler(store)

        val transaction = transaction(
            id = 4L,
            signature = "batch-sig-1",
            slot = 103L,
            events = listOf(
                VtokenWhitelistAdded(vault, alice, 1700000300L),
                VtokenWhitelistAdded(vault, bob, 1700000310L),
                VtokenWhitelistAdded(vault, charlie, 1700000320L),
            ),
        )

        handler.handle(transaction, dummyDslContext)

        assertEquals(3, store.received.size)
        val owners = store.received.map { it.owner }.sorted().map { it.toBase58() }
        val expectedOwners = listOf(alice, bob, charlie).map { it.toBase58() }.sorted()
        assertEquals(expectedOwners, owners)
        // All should be from the same transaction
        assertEquals(listOf("batch-sig-1", "batch-sig-1", "batch-sig-1"), store.received.map { it.signature })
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

    private class RecordingStore : VaultWhitelistEventStore {
        data class ReceivedEvent(
            val signature: String,
            val slot: Long,
            val vault: PublicKey,
            val owner: PublicKey,
            val eventType: String,
        )

        val received = mutableListOf<ReceivedEvent>()

        override fun insert(
            activityId: Long,
            signature: String,
            slot: Long,
            vault: PublicKey,
            owner: PublicKey,
            eventType: String,
            timestampSeconds: Long,
            tx: DSLContext,
        ) {
            received += ReceivedEvent(
                signature = signature,
                slot = slot,
                vault = vault,
                owner = owner,
                eventType = eventType,
            )
        }
    }

    private val dummyDslContext = DSL.using(SQLDialect.POSTGRES)
}
