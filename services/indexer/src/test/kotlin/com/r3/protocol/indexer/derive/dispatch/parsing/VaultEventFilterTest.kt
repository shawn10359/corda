package com.r3.protocol.indexer.derive.dispatch.parsing

import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey
import software.sava.core.borsh.Borsh
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.Base64

class VaultEventFilterTest {
    private val vault = PublicKey.fromBase58Encoded("11111111111111111111111111111112")
    private val otherVault = PublicKey.fromBase58Encoded("11111111111111111111111111111113")
    private val investor = PublicKey.fromBase58Encoded("11111111111111111111111111111114")
    private val vaultProgram = PublicKey.fromBase58Encoded("EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa")
    private val now = Instant.parse("2026-10-27T12:00:00Z")
    private val filter = VaultEventFilter(setOf(vault), Clock.fixed(now, ZoneOffset.UTC))

    @Test
    fun `accepts an event of a known vault with a plausible timestamp`() {
        assertTrue(filter.accepts(deposit(vault, now.epochSecond)))
        assertTrue(filter.accepts(deposit(vault, 0)))
    }

    @Test
    fun `rejects an event of an unknown vault`() {
        assertFalse(filter.accepts(deposit(otherVault, now.epochSecond)))
    }

    @Test
    fun `rejects an event with an out-of-range timestamp`() {
        assertFalse(filter.accepts(deposit(vault, Long.MAX_VALUE)))
        assertFalse(filter.accepts(deposit(vault, -1)))
        assertFalse(filter.accepts(deposit(vault, now.plusSeconds(2 * 86_400).epochSecond)))
    }

    @Test
    fun `parser drops rejected events and scopes to the frame with an accepted one`() {
        // Both frames are the vault program's, so only the filter tells them apart.
        val forged = settlement(otherVault, now.epochSecond)
        val genuine = settlement(vault, now.epochSecond)
        val metadata = """
            {
              "logMessages": [
                "Program ${vaultProgram.toBase58()} invoke [1]",
                "Program data: ${encode(forged)}",
                "Program ${vaultProgram.toBase58()} success",
                "Program ${vaultProgram.toBase58()} invoke [1]",
                "Program data: ${encode(genuine)}",
                "Program ${vaultProgram.toBase58()} success"
              ],
              "meta": { "innerInstructions": [] }
            }
        """.trimIndent()

        val row = RawTransactionRow(1, "sig", 1, 0, byteArrayOf(), metadata)
        val transaction = RawTransactionContextParser.parse(row, vaultProgram, filter)

        assertEquals(listOf(genuine), transaction.events)
        assertEquals(1, transaction.selectedInstructionIndex)
    }

    private fun deposit(vault: PublicKey, timestamp: Long) = DepositCreated(vault, investor, 1, 1_000_000, timestamp)

    private fun settlement(vault: PublicKey, timestamp: Long) =
        InvestmentSettled(vault, investor, 1, 1_000_000, 1_000_000, 100_000_000, 0, timestamp)

    private fun encode(event: Borsh): String =
        Base64.getEncoder().encodeToString(ByteArray(event.l()).also { event.write(it, 0) })
}
