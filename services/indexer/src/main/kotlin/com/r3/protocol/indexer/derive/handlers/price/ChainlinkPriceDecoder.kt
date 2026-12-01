package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.VtokenPriceOracle
import com.r3.protocol.indexer.derive.dispatch.parsing.TransactionInstructionAccountParser
import com.r3.protocol.indexer.derive.dispatch.parsing.TransactionLogParser
import com.r3.protocol.indexer.derive.dispatch.parsing.TransactionLogScopingSelector
import com.r3.protocol.indexer.derive.source.api.RawTransactionRow
import com.r3.protocol.indexer.idl.oracle_wrapper.instructions.UpdateChainlinkStreamCache
import io.github.oshai.kotlinlogging.KotlinLogging
import software.sava.core.tx.Instruction
import java.math.BigInteger
import java.util.Base64

/**
 * Decodes the vToken prices [oracle]'s wrapper caches through `update_chainlink_stream_cache`, e.g.
 * the NAV of a v9 feed.
 *
 * The wrapper emits no event, so the price is read from the report the Chainlink verifier returns to
 * it, which the runtime logs as `Program return: <verifier> <base64>` inside the wrapper's
 * instruction. The report is the one the wrapper decoded and checked, so its price, truncated to
 * [PRICE_DECIMALS], is exactly what the wrapper wrote to the price feed account. The signed report in
 * the instruction data would carry the same report, but snappy compressed and wrapped in the
 * signatures.
 *
 * Only successful transactions reach derive handlers, so a matched instruction always updated the
 * cache.
 */
class ChainlinkPriceDecoder(
    private val oracle: VtokenPriceOracle,
) {
    private val logger = KotlinLogging.logger {}
    private val oracleInvokeLine = "Program ${oracle.oracleProgramId.toBase58()} invoke [1]"

    fun decode(row: RawTransactionRow): List<VTokenPriceEvent> {
        val logMessages = TransactionLogParser.extractLogMessages(row.metadataJson)
        // Cheap pre-filter: most transactions never invoke the wrapper at top level.
        if (oracleInvokeLine !in logMessages) return emptyList()

        // The k-th top-level wrapper instruction runs in the k-th top-level wrapper frame of the logs.
        // Matching on that, rather than on the instruction index, keeps a top-level instruction that logs
        // no frame of its own (a signature-verification precompile) from shifting the match.
        val oracleInstructions = TransactionInstructionAccountParser.extractInstructions(row.txData, row.metadataJson)
            .withIndex()
            .filter { (_, instruction) -> instruction.programId().publicKey() == oracle.oracleProgramId }
        val oracleFrames = TransactionLogScopingSelector.topLevelFrameLogs(logMessages).values
            .filter { it.firstOrNull() == oracleInvokeLine }
        return oracleInstructions.withIndex().mapNotNull { (ordinal, indexed) ->
            val (instructionIndex, instruction) = indexed
            if (updatesOracleCache(instruction)) {
                decodeCacheUpdate(row, instructionIndex, oracleFrames.getOrNull(ordinal))
            } else {
                null
            }
        }
    }

    private fun updatesOracleCache(instruction: Instruction): Boolean {
        if (!UpdateChainlinkStreamCache.DISCRIMINATOR.test(instruction)) return false
        val accounts = instruction.accounts()
        return accounts.getOrNull(WRAPPER_CONFIG_ACCOUNT)?.publicKey() == oracle.wrapperConfig &&
            accounts.getOrNull(PRICE_FEED_ACCOUNT)?.publicKey() == oracle.priceFeed
    }

    private fun decodeCacheUpdate(
        row: RawTransactionRow,
        instructionIndex: Int,
        frameLogs: List<String>?,
    ): VTokenPriceEvent? {
        val report = frameLogs
            ?.let(::verifierReturnData)
            ?.let(ChainlinkReport::decode)
        if (report == null) {
            logger.warn {
                "oracle price skipped: no decodable verifier report in the logs of the cache update. " +
                    "signature=${row.signature}, instructionIndex=$instructionIndex, priceFeed=${oracle.priceFeed}"
            }
            return null
        }

        val priceRaw = report.price.divide(PRICE_SCALE)
        if (priceRaw.signum() < 0 || priceRaw.bitLength() >= Long.SIZE_BITS) {
            logger.warn {
                "oracle price skipped: report price ${report.price} does not fit the cached price. " +
                    "signature=${row.signature}, instructionIndex=$instructionIndex, priceFeed=${oracle.priceFeed}"
            }
            return null
        }

        return VTokenPriceEvent(
            mint = oracle.vtokenMint,
            priceRaw = priceRaw.toLong(),
            sourceEventType = SOURCE_EVENT_TYPE,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            // The wrapper caches the report's observations timestamp as the price's timestamp.
            timestampSeconds = report.observationsTimestamp,
        )
    }

    private fun verifierReturnData(frameLogs: List<String>): ByteArray? =
        frameLogs.lastOrNull { it.startsWith(VERIFIER_RETURN_PREFIX) }
            ?.removePrefix(VERIFIER_RETURN_PREFIX)
            ?.trim()
            ?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }

    companion object {
        /**
         * `vtoken_price_event.source_event_type` of these prices. Named after the instruction, as the
         * settlement prices are after their events, since the wrapper has no event to name it after.
         */
        const val SOURCE_EVENT_TYPE = "UpdateChainlinkStreamCache"

        /** Decimals of the price the wrapper caches (`VAULT_DECIMALS` in the program). */
        const val PRICE_DECIMALS = 6

        /** Chainlink's Data Streams verifier program, the same on devnet and mainnet. */
        const val VERIFIER_PROGRAM_ID = "Gt9S41PtjR58CbG9JhJ3J6vxesqrNAswbWYbLNTMZA3c"

        private const val VERIFIER_RETURN_PREFIX = "Program return: $VERIFIER_PROGRAM_ID "

        private val PRICE_SCALE = BigInteger.TEN.pow(ChainlinkReport.DECIMALS - PRICE_DECIMALS)

        // Positions in UpdateChainlinkStreamCacheContext, the instruction's account order.
        private const val WRAPPER_CONFIG_ACCOUNT = 4
        private const val PRICE_FEED_ACCOUNT = 5
    }
}
