package com.r3.protocol.indexer.derive.handlers.price

import java.math.BigInteger

/**
 * The fields the indexer reads from a verified Chainlink Data Streams report, as the Chainlink
 * verifier program returns it.
 *
 * The report is ABI encoded: one 32-byte big-endian word per field. Both schemas the oracle wrapper
 * accepts share the layout of the fields read here:
 *
 * | word | v3 (crypto)            | v9 (NAV)               |
 * |------|------------------------|------------------------|
 * | 0    | feed_id                | feed_id                |
 * | 2    | observations_timestamp | observations_timestamp |
 * | 6    | benchmark_price        | nav_per_share          |
 *
 * See https://docs.chain.link/data-streams/reference/report-schema-v3 and `-v9`.
 */
data class ChainlinkReport(
    val observationsTimestamp: Long,
    /** int192 with [DECIMALS] decimals: benchmark_price for v3, nav_per_share for v9. */
    val price: BigInteger,
) {
    companion object {
        const val DECIMALS = 18

        private const val WORD_SIZE = 32
        private const val FEED_ID_WORD = 0
        private const val OBSERVATIONS_TIMESTAMP_WORD = 2
        private const val PRICE_WORD = 6

        /** Word count per schema version, mirroring `chainlink_data_streams_report`'s decoders. */
        private val SCHEMA_WORDS = mapOf(3 to 9, 9 to 10)

        /**
         * Returns null for a report of a schema the oracle wrapper does not accept, or a truncated one.
         * The schema is carried in the first two bytes of the feed id.
         */
        fun decode(report: ByteArray): ChainlinkReport? {
            if (report.size < WORD_SIZE) return null
            val feedId = word(report, FEED_ID_WORD)
            val schemaVersion = ((feedId[0].toInt() and 0xFF) shl 8) or (feedId[1].toInt() and 0xFF)
            val words = SCHEMA_WORDS[schemaVersion] ?: return null
            if (report.size < words * WORD_SIZE) return null

            return ChainlinkReport(
                // uint32, so it always fits
                observationsTimestamp = BigInteger(1, word(report, OBSERVATIONS_TIMESTAMP_WORD)).toLong(),
                // int192 is sign-extended to the full word, so the two's complement read is exact
                price = BigInteger(word(report, PRICE_WORD)),
            )
        }

        private fun word(report: ByteArray, index: Int): ByteArray =
            report.copyOfRange(index * WORD_SIZE, (index + 1) * WORD_SIZE)
    }
}
