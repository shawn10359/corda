package com.r3.protocol.indexer.derive.dispatch.parsing

/**
 * Lines the runtime writes to a transaction's log to delimit program invocations.
 *
 * A program's own output is always prefixed `Program log:`, `Program data:` or `Program return:`,
 * so a program id is matched as a token without a colon: no program can log a line that passes for one.
 */
internal object ProgramLogLines {
    private const val PROGRAM_ID = """([^\s:]+)"""

    /** `Program <id> invoke [<depth>]`: group 1 is the program id, group 2 the depth. */
    val invokeRegex = Regex("""^Program\s+$PROGRAM_ID\s+invoke\s+\[(\d+)]$""")

    /** `Program <id> success` or `Program <id> failed: <error>`: group 1 is the program id. */
    val endRegex = Regex("""^Program\s+$PROGRAM_ID\s+(success|failed:.*)$""")

    /** Replaces the rest of the log once it exceeds the runtime's size limit. */
    const val TRUNCATED = "Log truncated"
}
