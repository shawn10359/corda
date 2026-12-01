package com.r3.protocol.indexer.derive.dispatch.parsing

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class TransactionLogScopingSelectorTest {

    @Test
    fun `selector returns scoped logs when exactly one top-level frame is decodable`() {
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program log: Instruction: CreateInvestmentProposal",
            "Program data: vault-event-payload",
            "Program AAA success",
            "Program BBB invoke [1]",
            "Program log: Instruction: OtherInstruction",
            "Program data: other-payload",
            "Program BBB success",
        )

        val metadata = """
        {
          "meta": {
            "innerInstructions": [
              { "index": 0, "instructions": [] },
              { "index": 1, "instructions": [] }
            ]
          }
        }
        """.trimIndent()

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = metadata,
            hasDecodablePayload = { frameLogs -> frameLogs.any { it == "Program data: vault-event-payload" } },
        )

        assertTrue(result.scoped)
        assertEquals(
            listOf(
                "Program AAA invoke [1]",
                "Program log: Instruction: CreateInvestmentProposal",
                "Program data: vault-event-payload",
                "Program AAA success",
            ),
            result.logs,
        )
    }

    @Test
    fun `selector auto-selects when exactly one frame is decodable`() {
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program log: Instruction: OtherInstruction",
            "Program data: other-payload",
            "Program AAA success",
            "Program BBB invoke [1]",
            "Program log: Instruction: VaultInstruction",
            "Program data: vault-event-payload",
            "Program BBB success",
        )

        val metadata = """
        {
          "meta": {
            "innerInstructions": [
              { "index": 0, "instructions": [] },
              { "index": 1, "instructions": [] }
            ]
          }
        }
        """.trimIndent()

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = metadata,
            hasDecodablePayload = { frameLogs -> frameLogs.any { it == "Program data: vault-event-payload" } },
        )

        assertTrue(result.scoped)
        assertEquals(
            listOf(
                "Program BBB invoke [1]",
                "Program log: Instruction: VaultInstruction",
                "Program data: vault-event-payload",
                "Program BBB success",
            ),
            result.logs,
        )
    }

    @Test
    fun `selector returns unscoped logs when metadata lacks innerInstructions`() {
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program log: Instruction: VaultInstruction",
            "Program data: vault-event-payload",
            "Program AAA success",
        )

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = "{}",
            hasDecodablePayload = { frameLogs -> frameLogs.any { it == "Program data: vault-event-payload" } },
        )

        assertFalse(result.scoped)
        assertEquals(logs, result.logs)
        assertEquals(null, result.instructionIndex)
    }

    // A single vault instruction (e.g. settle_investment) can emit more than one
    // Program data: line. The frame must be scoped as a whole so both events survive.
    @Test
    fun `selector scopes frame that emits two events`() {
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program log: Instruction: SettleInvestment",
            "Program data: first-event-payload",
            "Program data: second-event-payload",
            "Program AAA success",
        )

        val metadata = """
        {
          "meta": {
            "innerInstructions": [
              { "index": 0, "instructions": [] }
            ]
          }
        }
        """.trimIndent()

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = metadata,
            hasDecodablePayload = { frameLogs -> frameLogs.any { it.startsWith("Program data:") } },
        )

        assertTrue(result.scoped)
        assertEquals(logs, result.logs)
        assertEquals(0, result.instructionIndex)
    }

    // When vault calls the token program internally the log stream contains
    // depth-2 invoke/success pairs inside the outer depth-1 frame. Those
    // lines must be captured inside the frame, not treated as a second top-level frame.
    @Test
    fun `selector scopes frame that contains nested CPI invoke at depth 2`() {
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program log: Instruction: CreateInvestmentProposal",
            "Program TokenKEG invoke [2]",
            "Program TokenKEG success",
            "Program data: vault-event-payload",
            "Program AAA success",
            "Program BBB invoke [1]",
            "Program log: Instruction: OtherInstruction",
            "Program BBB success",
        )

        val metadata = """
        {
          "meta": {
            "innerInstructions": [
              { "index": 0, "instructions": [{}] },
              { "index": 1, "instructions": [] }
            ]
          }
        }
        """.trimIndent()

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = metadata,
            hasDecodablePayload = { frameLogs -> frameLogs.any { it == "Program data: vault-event-payload" } },
        )

        assertTrue(result.scoped)
        assertEquals(
            listOf(
                "Program AAA invoke [1]",
                "Program log: Instruction: CreateInvestmentProposal",
                "Program TokenKEG invoke [2]",
                "Program TokenKEG success",
                "Program data: vault-event-payload",
                "Program AAA success",
            ),
            result.logs,
        )
        assertEquals(0, result.instructionIndex)
    }

    @Test
    fun `selector auto-selects second frame when first frame is not decodable`() {
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program log: Instruction: OtherInstruction",
            "Program data: other-payload",
            "Program AAA success",
            "Program BBB invoke [1]",
            "Program log: Instruction: VaultInstruction",
            "Program data: vault-event-payload",
            "Program BBB success",
        )

        val metadata = """
        {
          "meta": {
            "innerInstructions": [
              { "index": 0, "instructions": [] },
              { "index": 1, "instructions": [] }
            ]
          }
        }
        """.trimIndent()

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = metadata,
            hasDecodablePayload = { frameLogs -> frameLogs.any { it == "Program data: vault-event-payload" } },
        )

        assertTrue(result.scoped)
        assertEquals(
            listOf(
                "Program BBB invoke [1]",
                "Program log: Instruction: VaultInstruction",
                "Program data: vault-event-payload",
                "Program BBB success",
            ),
            result.logs,
        )
        assertEquals(1, result.instructionIndex)
    }

    // When more than one frame has a decodable payload, the selector must not guess.
    @Test
    fun `selector returns unscoped logs when both frames are decodable and no instruction hint`() {
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program data: vault-event-payload-1",
            "Program AAA success",
            "Program BBB invoke [1]",
            "Program data: vault-event-payload-2",
            "Program BBB success",
        )

        val metadata = """
        {
          "meta": {
            "innerInstructions": [
              { "index": 0, "instructions": [] },
              { "index": 1, "instructions": [] }
            ]
          }
        }
        """.trimIndent()

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = metadata,
            hasDecodablePayload = { frameLogs -> frameLogs.any { it.startsWith("Program data:") } },
        )

        assertFalse(result.scoped)
        assertEquals(logs, result.logs)
    }

    @Test
    fun `program output that mimics invoke and end lines does not shift the frame index`() {
        // msg!("invoke [1]") and msg!("success") are logged with the "Program log:" prefix.
        val logs = listOf(
            "Program AAA invoke [1]",
            "Program log: invoke [1]",
            "Program log: success",
            "Program AAA success",
            "Program BBB invoke [1]",
            "Program data: vault-event-payload",
            "Program BBB success",
        )
        val metadata = """{ "meta": { "innerInstructions": [ { "index": 1, "instructions": [] } ] } }"""

        val result = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logs,
            metadataJson = metadata,
            hasDecodablePayload = { frameLogs -> frameLogs.any { it == "Program data: vault-event-payload" } },
        )

        assertTrue(result.scoped)
        assertEquals(1, result.instructionIndex)
        assertEquals(logs.subList(4, 7), result.logs)
        assertEquals(listOf(0, 1), TransactionLogScopingSelector.topLevelFrameLogs(logs).keys.toList())
    }
}
