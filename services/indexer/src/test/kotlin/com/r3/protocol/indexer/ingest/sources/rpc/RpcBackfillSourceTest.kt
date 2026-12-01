package com.r3.protocol.indexer.ingest.sources.rpc

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SlotEventSink
import io.mockk.every
import io.mockk.mockk
import io.mockk.mockkStatic
import io.mockk.unmockkStatic
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.rpc.json.http.request.Commitment
import software.sava.rpc.json.http.response.TxSig
import java.util.OptionalInt
import java.util.OptionalLong

class RpcBackfillSourceTest {
    private val programId = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val adapterFileClass = "com.r3.protocol.indexer.ingest.sources.rpc.SolanaClientSlotEventAdapterKt"

    @AfterEach
    fun tearDown() {
        unmockkStatic(adapterFileClass)
    }

    @Test
    fun `assigns distinct increasing orderInSlot to multiple signatures landing in the same slot`() = runBlocking {
        mockkStatic(adapterFileClass)

        // RPC returns newest-to-oldest; SignatureRangeFetcher reverses this, so the emission order
        // ends up: sig-a, sig-b, sig-c (slot 100), then sig-d, sig-e (slot 101).
        val page = listOf(
            txSig(slot = 101L, signature = "sig-e"),
            txSig(slot = 101L, signature = "sig-d"),
            txSig(slot = 100L, signature = "sig-c"),
            txSig(slot = 100L, signature = "sig-b"),
            txSig(slot = 100L, signature = "sig-a"),
        )

        val solanaClient = mockk<SolanaClient>()
        every {
            solanaClient.call(SolanaRpcClient::getSignaturesForAddress, programId, 1_000)
        } returns page
        every { solanaClient.getRawTransaction(any(), any()) } answers {
            // For a mocked extension function, arg 0 is the SolanaClient receiver.
            val signature = secondArg<String>()
            val orderInSlot = thirdArg<Long>()
            val slot = page.first { it.signature() == signature }.slot()
            SlotEvent.Transaction(
                RawTransaction(
                    signature = signature,
                    slot = slot,
                    orderInSlot = orderInSlot,
                    txData = ByteArray(0),
                    metadataJson = "{}",
                )
            )
        }

        val emitted = mutableListOf<SlotEvent.Transaction>()
        val result = RpcBackfillSource(solanaClient, programId).backfill(
            fromSlotInclusive = 100L,
            toSlotInclusive = 101L,
            sink = SlotEventSink { emitted += it as SlotEvent.Transaction },
        )

        assertEquals(5L, result.transactionsEmitted)
        assertEquals(
            listOf(
                Triple("sig-a", 100L, 0L),
                Triple("sig-b", 100L, 1L),
                Triple("sig-c", 100L, 2L),
                Triple("sig-d", 101L, 0L),
                Triple("sig-e", 101L, 1L),
            ),
            emitted.map { Triple(it.rawTransaction.signature, it.rawTransaction.slot, it.rawTransaction.orderInSlot) },
        )
    }

    private fun txSig(slot: Long, signature: String): TxSig = TxSig(
        slot,
        OptionalInt.empty(),
        OptionalLong.empty(),
        Commitment.CONFIRMED,
        signature,
        null,
        null,
    )
}
