package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.VtokenPriceOracle
import com.r3.protocol.indexer.derive.dispatch.parsing.TransactionInstructionAccountParser
import com.r3.protocol.indexer.derive.dispatch.parsing.TransactionLogParser
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey
import software.sava.core.accounts.meta.AccountMeta
import software.sava.core.tx.Instruction
import software.sava.core.tx.Transaction
import tools.jackson.databind.json.JsonMapper
import tools.jackson.databind.node.ObjectNode
import java.util.Base64

/**
 * Runs against a real devnet `update_chainlink_stream_cache` transaction, captured with
 * `getTransaction` (base64 encoding, as the indexer ingests it), that cached a v9 NAV report.
 */
class ChainlinkPriceDecoderTest {
    private val oracle = VtokenPriceOracle(
        vtokenMint = PublicKey.fromBase58Encoded("11111111111111111111111111111113"),
        oracleProgramId = PublicKey.fromBase58Encoded("BXpjUkCzX8Whdb9Xk6ARCUkTDrMAMtVH2fXXx4HodMmq"),
        wrapperConfig = PublicKey.fromBase58Encoded("2BuqdyKAa5ExD5ctqc2MuMV9pPAgheJosdxXr49e6fzc"),
        priceFeed = PublicKey.fromBase58Encoded("D3mXKCe8fNKxj7MUvyVW29PfiqmHmqp8B6BHuR1M9q3A"),
    )

    @Test
    fun `decodes the price the wrapper cached from the verified report`() {
        val events = ChainlinkPriceDecoder(oracle).decode(fixtureRow())

        assertEquals(
            listOf(
                VTokenPriceEvent(
                    mint = oracle.vtokenMint,
                    // 1020025000000000000 in the report (18 decimals), matching the program's own
                    // `Benchmark price [...], price [1020025]` log.
                    priceRaw = 1020025L,
                    sourceEventType = "UpdateChainlinkStreamCache",
                    activityId = 1L,
                    signature = SIGNATURE,
                    slot = 503390234L,
                    timestampSeconds = 1790240172L,
                ),
            ),
            events,
        )
    }

    @Test
    fun `ignores cache updates of another price feed`() {
        val otherFeed = oracle.copy(priceFeed = OTHER_ACCOUNT)

        assertEquals(emptyList<VTokenPriceEvent>(), ChainlinkPriceDecoder(otherFeed).decode(fixtureRow()))
    }

    @Test
    fun `ignores cache updates through another wrapper config`() {
        val otherConfig = oracle.copy(wrapperConfig = OTHER_ACCOUNT)

        assertEquals(emptyList<VTokenPriceEvent>(), ChainlinkPriceDecoder(otherConfig).decode(fixtureRow()))
    }

    @Test
    fun `ignores instructions of another program`() {
        val otherProgram = oracle.copy(oracleProgramId = OTHER_ACCOUNT)

        assertEquals(emptyList<VTokenPriceEvent>(), ChainlinkPriceDecoder(otherProgram).decode(fixtureRow()))
    }

    @Test
    fun `skips a cache update whose verifier report is not in the logs`() {
        val row = fixtureRow { logs ->
            logs.filterNot { it.startsWith("Program return: ${ChainlinkPriceDecoder.VERIFIER_PROGRAM_ID}") }
        }

        assertEquals(emptyList<VTokenPriceEvent>(), ChainlinkPriceDecoder(oracle).decode(row))
    }

    @Test
    fun `matches the cache update to its logs past a top-level instruction that logs nothing`() {
        // A signature-verification precompile ahead of the wrapper: it is a top-level instruction, but
        // writes no `invoke [1]` frame, so the wrapper's frame is the first in the logs, not the second.
        val fixture = fixtureRow()
        val instructions = TransactionInstructionAccountParser.extractInstructions(fixture.txData, fixture.metadataJson)
        val precompile = Instruction.createInstruction(ED25519_PRECOMPILE, emptyList(), byteArrayOf(0))
        val txData = Base64.getDecoder().decode(
            Transaction.createTx(AccountMeta.createFeePayer(PAYER), listOf(precompile) + instructions)
                .base64EncodeToString(),
        )

        val events = ChainlinkPriceDecoder(oracle).decode(fixture.copy(txData = txData))

        assertEquals(listOf(1020025L), events.map { it.priceRaw })
    }

    @Test
    fun `skips a cache update whose logs were truncated`() {
        val row = fixtureRow { logs -> logs.dropLast(1) + "Log truncated" }

        assertEquals(emptyList<VTokenPriceEvent>(), ChainlinkPriceDecoder(oracle).decode(row))
    }

    private fun fixtureRow(editLogs: (List<String>) -> List<String> = { it }): RawTransactionRow {
        val fixture = checkNotNull(javaClass.getResourceAsStream(FIXTURE)) { "missing $FIXTURE" }
            .use { MAPPER.readTree(it) }
        val meta = fixture.required("meta") as ObjectNode
        val logs = editLogs(TransactionLogParser.extractLogMessages(meta.toString()))
        meta.putArray("logMessages").apply { logs.forEach { add(it) } }
        return RawTransactionRow(
            id = 1L,
            signature = fixture.required("signature").asString(),
            slot = fixture.required("slot").asLong(),
            orderInSlot = 0L,
            txData = Base64.getDecoder().decode(fixture.required("transaction").asString()),
            metadataJson = meta.toString(),
        )
    }

    private companion object {
        /** Real devnet transaction. */
        const val FIXTURE = "/oracle/devnet-update-chainlink-stream-cache.json"
        const val SIGNATURE =
            "3c62Ly6DsbZL4rShKrSNvT2d7U9BudCrnd58sNaPnaepjWveMu4bshDL5bGB3dwGXG9BfK9RJnd7xPNVrgAwSEEV"
        val PAYER: PublicKey = PublicKey.fromBase58Encoded("AXixfqbXVYuyiofvxCYS22wK35SmXSwWVbB2csteVsjq")
        val ED25519_PRECOMPILE: PublicKey = PublicKey.fromBase58Encoded("Ed25519SigVerify111111111111111111111111111")
        val OTHER_ACCOUNT: PublicKey = PublicKey.fromBase58Encoded("11111111111111111111111111111114")
        val MAPPER: JsonMapper = JsonMapper.builder().build()
    }
}
