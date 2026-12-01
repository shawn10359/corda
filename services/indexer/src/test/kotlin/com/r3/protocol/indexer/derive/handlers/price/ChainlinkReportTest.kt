package com.r3.protocol.indexer.derive.handlers.price

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.math.BigInteger

class ChainlinkReportTest {
    @Test
    fun `decodes a v3 report`() {
        val report = report(schemaVersion = 3, words = 9, observationsTimestamp = 1_700_000_000L, price = PRICE)

        assertEquals(
            ChainlinkReport(
                observationsTimestamp = 1_700_000_000L,
                price = PRICE,
            ),
            ChainlinkReport.decode(report),
        )
    }

    @Test
    fun `reads the price as a signed int192`() {
        val report = report(schemaVersion = 9, words = 10, observationsTimestamp = 1L, price = PRICE.negate())

        assertEquals(PRICE.negate(), ChainlinkReport.decode(report)?.price)
    }

    @Test
    fun `rejects a schema the oracle wrapper does not accept`() {
        val report = report(schemaVersion = 4, words = 10, observationsTimestamp = 1L, price = PRICE)

        assertNull(ChainlinkReport.decode(report))
    }

    @Test
    fun `rejects a report shorter than its schema`() {
        val report = report(schemaVersion = 9, words = 9, observationsTimestamp = 1L, price = PRICE)

        assertNull(ChainlinkReport.decode(report))
        assertNull(ChainlinkReport.decode(ByteArray(0)))
    }

    private fun report(
        schemaVersion: Int,
        words: Int,
        observationsTimestamp: Long,
        price: BigInteger,
    ): ByteArray {
        val report = ByteArray(words * 32)
        report[0] = (schemaVersion shr 8).toByte()
        report[1] = schemaVersion.toByte()
        for (i in 2 until 32) report[i] = 0xAB.toByte()
        putWord(report, 2, BigInteger.valueOf(observationsTimestamp))
        putWord(report, 6, price)
        return report
    }

    /** Big-endian two's complement, sign-extended to the full word, as ABI encoding does. */
    private fun putWord(report: ByteArray, index: Int, value: BigInteger) {
        val bytes = value.toByteArray()
        val fill = if (value.signum() < 0) 0xFF.toByte() else 0
        val start = index * 32
        report.fill(fill, start, start + 32 - bytes.size)
        bytes.copyInto(report, start + 32 - bytes.size)
    }

    private companion object {
        val PRICE = BigInteger("1020025000000000000")
    }
}
