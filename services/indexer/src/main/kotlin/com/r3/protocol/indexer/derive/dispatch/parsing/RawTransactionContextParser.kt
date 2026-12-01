package com.r3.protocol.indexer.derive.dispatch.parsing

import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import io.github.oshai.kotlinlogging.KotlinLogging
import software.sava.core.accounts.PublicKey
import java.util.Base64

/**
 * Parses a [RawTransactionRow] into a [Transaction] by extracting vault events from the raw metadata JSON.
 */
object RawTransactionContextParser {
    private val logger = KotlinLogging.logger {}

    fun parse(row: RawTransactionRow, vaultProgramId: PublicKey, filter: VaultEventFilter): Transaction {
        val logMessages = TransactionLogParser.extractLogMessages(row.metadataJson)
        if (logMessages.isEmpty()) {
            return Transaction(row = row, selectedInstructionIndex = null, events = emptyList())
        }
        if (ProgramLogLines.TRUNCATED in logMessages) {
            logger.warn {
                "transaction logs are truncated, vault events after the cut are lost. signature=${row.signature}"
            }
        }

        val scoped = TransactionLogScopingSelector.selectLogsForInstruction(
            logMessages = logMessages,
            metadataJson = row.metadataJson,
            hasDecodablePayload = { frameLogs -> parseVaultEvents(frameLogs, vaultProgramId).any(filter::accepts) },
        )
        val events = filter.select(parseVaultEvents(scoped.logs, vaultProgramId), row.signature)
        return Transaction(row, scoped.instructionIndex, events)
    }

    /** Decodes the vault events in [logMessages] that [vaultProgramId] emitted, see [emittedDataLines]. */
    fun parseVaultEvents(logMessages: List<String>, vaultProgramId: PublicKey): List<VaultEvent> {
        return emittedDataLines(logMessages, vaultProgramId.toBase58())
            .asSequence()
            .mapNotNull { line ->
                val base64 = line.removePrefix(PROGRAM_DATA_PREFIX).trim()
                try {
                    Base64.getDecoder().decode(base64)
                } catch (_: IllegalArgumentException) {
                    null
                }
            }
            .mapNotNull(VaultEvent::read)
            .toList()
    }

    /**
     * The `Program data:` lines logged while [programId] was the executing program, at the top level or
     * in a CPI. Any program can log a payload that decodes as a vault event, so only the program the
     * runtime's invoke lines show as running can be trusted as its emitter. A log whose invocations do
     * not nest yields nothing, as the emitter cannot then be told.
     */
    private fun emittedDataLines(logMessages: List<String>, programId: String): List<String> {
        val callStack = ArrayDeque<String>()
        val dataLines = mutableListOf<String>()
        for (line in logMessages) {
            val invoke = ProgramLogLines.invokeRegex.find(line)
            val end = ProgramLogLines.endRegex.find(line)
            when {
                invoke != null -> callStack.addLast(invoke.groupValues[1])
                end != null -> if (callStack.removeLastOrNull() != end.groupValues[1]) return notNested()
                line == ProgramLogLines.TRUNCATED -> break
                line.startsWith(PROGRAM_DATA_PREFIX) && callStack.lastOrNull() == programId -> dataLines += line
            }
        }
        return dataLines
    }

    private fun notNested(): List<String> {
        logger.warn { "ignoring vault events of a log whose invocations do not nest" }
        return emptyList()
    }

    private const val PROGRAM_DATA_PREFIX = "Program data: "
}
