package com.r3.protocol.indexer.derive.dispatch.parsing

import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey
import software.sava.core.borsh.Borsh
import java.util.Base64

class RawTransactionContextParserTest {
    private val vaultProgram = PublicKey.fromBase58Encoded("EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa")
    private val vault = vaultProgram.toBase58()
    private val forger = "1thX6LZfHDZZKUs92febYZhYRcXddmzfzF2NvTkPNE"
    private val multisig = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf"
    private val tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
    private val genuine = settlement(proposalId = 1, vtokenPrice = 1_000_000)
    private val forged = settlement(proposalId = 2, vtokenPrice = 100_000_000)
    private val filter = VaultEventFilter(setOf(PublicKey.fromBase58Encoded("11111111111111111111111111111112")))

    @Test
    fun `an event logged by a program other than the vault is ignored`() {
        val logs = listOf(
            "Program $forger invoke [1]",
            data(forged),
            "Program $forger success",
        )

        assertEquals(emptyList<VaultEvent>(), parse(logs))
    }

    @Test
    fun `a foreign frame next to a genuine vault frame leaves only the genuine event, scoped to its frame`() {
        val logs = listOf(
            "Program $forger invoke [1]",
            data(forged),
            "Program $forger success",
            "Program $vault invoke [1]",
            data(genuine),
            "Program $vault success",
        )

        val row = row(logs, innerInstructionParents = 2)
        val transaction = RawTransactionContextParser.parse(row, vaultProgram, filter)

        assertEquals(listOf(genuine), transaction.events)
        assertEquals(1, transaction.selectedInstructionIndex)
    }

    @Test
    fun `an event the vault emits in a CPI is decoded, one a program it calls logs is not`() {
        val logs = listOf(
            "Program $multisig invoke [1]",
            data(forged),
            "Program $vault invoke [2]",
            "Program $tokenProgram invoke [3]",
            data(forged),
            "Program $tokenProgram success",
            data(genuine),
            "Program $vault success",
            "Program $multisig success",
        )

        assertEquals(listOf(genuine), parse(logs))
    }

    @Test
    fun `a program cannot log a line that passes for the vault's invocation`() {
        // msg!("<vault> invoke [1]") is logged as "Program log: <vault> invoke [1]", and msg!("invoke [1]")
        // as "Program log: invoke [1]"; neither is a runtime invoke line.
        val logs = listOf(
            "Program $forger invoke [1]",
            "Program log: $vault invoke [2]",
            "Program log: invoke [2]",
            data(forged),
            "Program $forger success",
        )

        assertEquals(emptyList<VaultEvent>(), parse(logs))
    }

    @Test
    fun `events are kept up to a truncation and nothing after it is read`() {
        val logs = listOf(
            "Program $vault invoke [1]",
            data(genuine),
            ProgramLogLines.TRUNCATED,
            data(forged),
        )

        assertEquals(listOf(genuine), parse(logs))
    }

    @Test
    fun `a log whose invocations do not nest yields no events`() {
        val logs = listOf(
            "Program $vault invoke [1]",
            data(genuine),
            "Program $forger success",
        )

        assertEquals(emptyList<VaultEvent>(), parse(logs))
    }

    private fun parse(logs: List<String>): List<VaultEvent> =
        RawTransactionContextParser.parseVaultEvents(logs, vaultProgram)

    private fun row(logs: List<String>, innerInstructionParents: Int): RawTransactionRow {
        val logsJson = logs.joinToString(",") { "\"$it\"" }
        val innerJson = (0 until innerInstructionParents).joinToString(",") { """{"index":$it,"instructions":[]}""" }
        val metadata = """{"logMessages":[$logsJson],"meta":{"innerInstructions":[$innerJson]}}"""
        return RawTransactionRow(1, "sig", 1, 0, byteArrayOf(), metadata)
    }

    private fun settlement(proposalId: Long, vtokenPrice: Long) = InvestmentSettled(
        PublicKey.fromBase58Encoded("11111111111111111111111111111112"),
        PublicKey.fromBase58Encoded("11111111111111111111111111111113"),
        proposalId,
        1_000_000,
        1_000_000,
        vtokenPrice,
        0,
        1_790_000_000,
    )

    private fun data(event: Borsh): String =
        "Program data: " + Base64.getEncoder().encodeToString(ByteArray(event.l()).also { event.write(it, 0) })
}
