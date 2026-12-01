package com.r3.protocol.indexer.derive.dispatch.parsing

import tools.jackson.databind.json.JsonMapper
import java.util.ArrayDeque

/**
 * Ensures to decode vault events out of log lines that belong to a matching instruction in the same transaction.
 */
object TransactionLogScopingSelector {

    private val objectMapper = JsonMapper.builder().build()

    data class InvokeFrame(
        val depth: Int,
        val topLevelInstructionIndex: Int,
    )

    /**
     * Result of attempting to narrow a transaction's flat log stream down to the
     * single top-level instruction that produced the activity being processed.
     *
     * @property logs the log lines that should be decoded for this activity.
     * When [scoped] is `true`, this is a subset of the transaction logs belonging
     * to exactly one matched top-level instruction frame. When [scoped] is `false`,
     * this is the original full transaction log list.
     * @property scoped whether the selector was able to isolate one
     * top-level instruction frame. `false` means the selector fell back to the full transaction logs,
     * because the row points to an inner instruction or because matching was ambiguous.
     */
    data class ScopedLogsResult(
        val logs: List<String>,
        val scoped: Boolean,
        val instructionIndex: Int?,
    )

    private data class TopLevelFrame(
        val instructionIndex: Int,
        val logs: List<String>,
    )

    /**
     * Attempts to scope flat transaction logs to one top-level instruction frame.
     *
     * Matching requires usable `meta.innerInstructions` metadata.
     *
     * The selector auto-selects the instruction frame only if exactly one top-level frame
     * is decodable via [hasDecodablePayload] (uniquely decodable case).
     *
     * If no unique frame can be selected, the result is unscoped (`scoped=false`)
     * and returns the original [logMessages].
     */
    fun selectLogsForInstruction(
        logMessages: List<String>,
        metadataJson: String,
        hasDecodablePayload: (List<String>) -> Boolean,
    ): ScopedLogsResult {
        var scopedLogs: List<String>? = null
        var selectedInstructionIndex: Int? = null

        val topLevelFrames = extractTopLevelFrames(logMessages)
        if (topLevelFrames.isNotEmpty() && hasUsableInnerInstructionMetadata(topLevelFrames.size, metadataJson)) {
            val targetFrame = resolveTargetFrame(topLevelFrames, hasDecodablePayload)
            if (targetFrame != null && targetFrame.logs.isNotEmpty() && hasDecodablePayload(targetFrame.logs)) {
                scopedLogs = targetFrame.logs
                selectedInstructionIndex = targetFrame.instructionIndex
            }
        }

        return if (scopedLogs != null) {
            ScopedLogsResult(scopedLogs, scoped = true, instructionIndex = selectedInstructionIndex)
        } else {
            ScopedLogsResult(logMessages, scoped = false, instructionIndex = null)
        }
    }

    /**
     * Splits flat transaction logs into the logs of each top-level instruction, keyed by instruction
     * index. A frame is only present if its closing line was logged, so a truncated log leaves the
     * instructions it cut off out of the map.
     */
    fun topLevelFrameLogs(logMessages: List<String>): Map<Int, List<String>> =
        extractTopLevelFrames(logMessages).associate { it.instructionIndex to it.logs }

    private fun resolveTargetFrame(
        topLevelFrames: List<TopLevelFrame>,
        hasDecodablePayload: (List<String>) -> Boolean,
    ): TopLevelFrame? {
        val matches = topLevelFrames.filter { frame ->
            frame.logs.isNotEmpty() && hasDecodablePayload(frame.logs)
        }
        return if (matches.size == 1) matches.single() else null
    }

    private fun hasUsableInnerInstructionMetadata(frameCount: Int, metadataJson: String): Boolean {
        return runCatching {
            val root = objectMapper.readTree(metadataJson)
            val innerInstructions = root.path("meta").path("innerInstructions")
            if (!innerInstructions.isArray) return@runCatching false

            // Validate that the largest parent instruction index declared in innerInstructions
            // is compatible with extracted top-level frame count.
            val maxParentIndex = innerInstructions.mapNotNull { node ->
                node.path("index").takeIf { it.isInt }?.asInt()
            }.maxOrNull() ?: -1

            maxParentIndex < frameCount
        }.getOrElse { false }
    }

    private fun extractTopLevelFrames(logMessages: List<String>): List<TopLevelFrame> {
        val stack = ArrayDeque<InvokeFrame>()
        val topLevelFrames = mutableListOf<TopLevelFrame>()
        var topLevelInstructionCursor = -1
        var topLevelBuffer: MutableList<String>? = null

        for (line in logMessages) {
            val invokeMatch = ProgramLogLines.invokeRegex.find(line)
            if (invokeMatch != null) {
                val depth = invokeMatch.groupValues[2].toIntOrNull()
                if (depth == 1) {
                    topLevelInstructionCursor += 1
                    topLevelBuffer = mutableListOf()
                }
                val frame = InvokeFrame(
                    depth = depth ?: (stack.lastOrNull()?.depth?.plus(1) ?: 1),
                    topLevelInstructionIndex = topLevelInstructionCursor,
                )
                stack.addLast(frame)
            }

            topLevelBuffer?.add(line)

            if (ProgramLogLines.endRegex.matches(line) && stack.isNotEmpty()) {
                val frame = stack.removeLast()
                if (frame.depth == 1) {
                    val captured = topLevelBuffer?.toList() ?: emptyList()
                    topLevelFrames += TopLevelFrame(frame.topLevelInstructionIndex, captured)
                    topLevelBuffer = null
                }
            }
        }

        return topLevelFrames
    }
}
