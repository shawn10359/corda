package com.r3.protocol.indexer.projector.pnl

import com.r3.protocol.indexer.derive.handlers.price.ChainlinkPriceDecoder
import com.r3.protocol.indexer.derive.handlers.price.VTokenPriceEvent
import com.r3.protocol.indexer.derive.handlers.price.VTokenPriceEventDbStore
import com.r3.protocol.indexer.jooq.tables.InvestorPnlDailySnapshot
import com.r3.protocol.indexer.jooq.tables.records.InvestorPnlDailySnapshotRecord
import com.r3.protocol.indexer.jooq.tables.references.INVESTOR_PNL_DAILY_SNAPSHOT
import com.r3.protocol.indexer.jooq.tables.references.NETTING_EVENT
import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_BALANCE_EVENT
import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_PRICE_EVENT
import com.r3.protocol.indexer.support.PostgresExtension
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.runBlocking
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.extension.ExtendWith
import software.sava.core.accounts.PublicKey
import java.time.OffsetDateTime
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/**
 * Integration tests for [InvestorPnlDbStore]: one [investor_pnl_daily_snapshot] row per investor
 * per NAV date, holding running (value, cumulative deposits settled, cumulative redemptions
 * settled) totals. Windowed PnL — computed by [com.r3.protocol.indexer.query.QueryRepository], not
 * this store — is a subtraction between two rows:
 *
 *   pnl = (endValue - startValue) + redemptionsInWindow - depositsInWindow
 *
 * so these tests mostly assert the stored per-day fields are correct and let the scenario
 * docstrings work out what a window built from them would produce.
 */
@Suppress("LargeClass")
@ExtendWith(PostgresExtension::class)
class InvestorPnlDbStoreIntegrationTest(private val dataSource: HikariDataSource) {

    private val snapshotTable = InvestorPnlDailySnapshot.INVESTOR_PNL_DAILY_SNAPSHOT
    private val dsl get() = DSL.using(dataSource, SQLDialect.POSTGRES)

    private var investorSeq = 0
    private var proposalSeq = 1L
    private var activitySlotSeq = 0L
    private val balanceMap = mutableMapOf<String, Long>()

    private companion object {
        const val ORACLE_NAV = 1_022_593L
        const val SETTLEMENT_PRICE = 1_021_891L
        const val MINT = "1111111111111111111111111111111M"
        const val VAULT = "1111111111111111111111111111111V"
    }

    // A NAV "day" is just an index; each maps to a distinct calendar date at a fixed intraday
    // NAV-strike time, so consecutive days are always distinct dates regardless of the real clock.
    private val day0 = OffsetDateTime.of(2026, 1, 5, 16, 0, 0, 0, ZoneOffset.UTC)
    private fun day(n: Long): OffsetDateTime = day0.plusDays(n)

    @BeforeEach
    fun reset() {
        dsl.execute("TRUNCATE raw_transaction RESTART IDENTITY CASCADE")
        dsl.deleteFrom(VTOKEN_PRICE_EVENT).execute()
        dsl.deleteFrom(VTOKEN_BALANCE_EVENT).execute()
        dsl.deleteFrom(NETTING_EVENT).execute()
        dsl.deleteFrom(INVESTOR_PNL_DAILY_SNAPSHOT).execute()
        dsl.execute("TRUNCATE projector_source_cursor")
        investorSeq = 0
        proposalSeq = 1L
        activitySlotSeq = 0L
        balanceMap.clear()
    }

    // ── Fluent helpers ────────────────────────────────────────────────────────

    private fun investor(): String = "1111111111111111111111111111111${'A' + investorSeq++}"

    private fun priceAt(dayN: Long, raw: Long) = insertPrice(raw, day(dayN))

    private fun mintAt(dayN: Long, investor: String, amount: Long) {
        val post = (balanceMap[investor] ?: 0L) + amount
        balanceMap[investor] = post
        insertBalanceEvent(investor, "MINT", delta = amount, post = post, ts = day(dayN))
    }

    private fun transferAt(dayN: Long, investor: String, delta: Long) {
        val post = (balanceMap[investor] ?: 0L) + delta
        balanceMap[investor] = post
        insertBalanceEvent(investor, "TRANSFER", delta = delta, post = post, ts = day(dayN))
    }

    private fun depositAt(dayN: Long, investor: String, usdcRaw: Long) =
        insertSettledDeposit(investor, proposalSeq++, usdcRaw, settledTs = day(dayN))

    // ── Scenarios ────────────────────────────────────────────────────────────

    @Test
    fun `daily snapshot tracks balance and value across NAV dates`() = runBlocking {
        val investor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        priceAt(1, 1_050_000L)
        priceAt(2, 1_100_000L)

        recompute()

        val rows = rowsFor(investor)
        assertEquals(3, rows.size, "one row per NAV date")
        assertRow(rows[0], day = 0, balance = 1_000_000L, price = 1_000_000L, value = 1_000_000L)
        assertRow(rows[1], day = 1, balance = 1_000_000L, price = 1_050_000L, value = 1_050_000L)
        assertRow(rows[2], day = 2, balance = 1_000_000L, price = 1_100_000L, value = 1_100_000L)
    }

    @Test
    fun `settled deposits accumulate in cumulative_deposits_settled_usdc_raw`() = runBlocking {
        // day0: price 1.00; deposit 1 000 000 -> 1 000 000 vTokens
        // day1: price 1.00 flat; deposit 500 000 more -> 500 000 vTokens
        // day2: price 1.10 (+10%)
        // Window day0 -> day2: pnl = (1 650 000 - 1 000 000) + 0 - 500 000 = 150 000
        //   (1 500 000 contributed total, final value 1 650 000 -> 150 000 raw gain)
        val investor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L)

        priceAt(1, 1_000_000L)
        mintAt(1, investor, 500_000L)
        depositAt(1, investor, 500_000L)

        priceAt(2, 1_100_000L)

        recompute()

        val rows = rowsFor(investor)
        assertEquals(3, rows.size)
        assertEquals(1_500_000L, rows[2].vtokenBalanceRaw)
        assertEquals(1_650_000L, rows[2].valueUsdcRaw)
        assertEquals(1_500_000L, rows[2].cumulativeDepositsSettledUsdcRaw)
        assertEquals(0L, rows[2].cumulativeRedemptionsSettledUsdcRaw)

        val pnl = (rows[2].valueUsdcRaw!! - rows[0].valueUsdcRaw!!) +
            (rows[2].cumulativeRedemptionsSettledUsdcRaw!! - rows[0].cumulativeRedemptionsSettledUsdcRaw!!) -
            (rows[2].cumulativeDepositsSettledUsdcRaw!! - rows[0].cumulativeDepositsSettledUsdcRaw!!)
        assertEquals(150_000L, pnl)
    }

    @Test
    fun `netted redemption cash-out is recognized the same day the balance drops`() = runBlocking {
        // day0: price 1.00; MINT 1 000 000
        // day1: price 1.05 (+5%); 400 000 vTokens transferred out via netting for 420 000 USDC
        //   (400 000 * 1.05) — recognized as a redemption cash flow at netting time, not deferred
        //   to formal settlement.
        // Window day0 -> day1: pnl = (630 000 - 1 000 000) + 420 000 - 0 = 50 000
        //   Sanity check: unrealized position pre-redemption would be 1 050 000 (1 000 000 @ +5%);
        //   after redeeming 400 000 tokens at the prevailing price, wealth = 630 000 remaining
        //   position + 420 000 cash = 1 050 000, i.e. +50 000 vs. the original 1 000 000 — matches.
        val investor = investor()
        val counterpartyDepositor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)

        priceAt(1, 1_050_000L)
        transferAt(1, investor, -400_000L)
        insertNettingEvent(
            depositor = counterpartyDepositor,
            redeemer = investor,
            depositProposalId = 1L,
            redemptionProposalId = 1L,
            usdcAmountRaw = 420_000L,
            vtokenAmountRaw = 400_000L,
            vtokenPriceRaw = 1_050_000L,
            ts = day(1),
        )

        recompute()

        val rows = rowsFor(investor)
        assertEquals(2, rows.size)
        assertRow(rows[1], day = 1, balance = 600_000L, price = 1_050_000L, value = 630_000L)
        assertEquals(420_000L, rows[1].cumulativeRedemptionsSettledUsdcRaw)

        val pnl = (rows[1].valueUsdcRaw!! - rows[0].valueUsdcRaw!!) +
            (rows[1].cumulativeRedemptionsSettledUsdcRaw!! - rows[0].cumulativeRedemptionsSettledUsdcRaw!!) -
            (rows[1].cumulativeDepositsSettledUsdcRaw!! - rows[0].cumulativeDepositsSettledUsdcRaw!!)
        assertEquals(50_000L, pnl, "the price gain on the redeemed portion should not read as a loss")
    }

    /**
     * A formal (non-netted) redemption moves its vTokens out of the investor's account at request
     * time — `create_redemption_proposal` locks them in the vault's escrow — but pays its USDC only
     * at settlement. Between the two the investor still owns that claim, so their PnL must not move.
     *
     * day0: price 1.00; deposit 1 000 000 -> MINT 1 000 000
     * day1: price 1.00 flat; request redemption of 400 000 vTokens (locked in escrow)
     * day2: price 1.00 flat; redemption settles, 400 000 USDC paid, escrowed vTokens burned
     * Price never moves, so PnL over every window is 0.
     */
    @Test
    fun `a pending redemption does not read as a loss before it settles`() = runBlocking {
        val investor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L)

        priceAt(1, 1_000_000L)
        transferAt(1, investor, -400_000L) // locked in escrow; escrow's own side is not the investor's
        val proposalId = proposalSeq++
        insertRedemptionCreated(investor, proposalId, vtokenRaw = 400_000L, usdcExpectedRaw = 400_000L, ts = day(1))

        priceAt(2, 1_000_000L)
        insertRedemptionSettled(investor, proposalId, vtokenRaw = 400_000L, usdcPaidRaw = 400_000L, ts = day(2))

        recompute()

        val rows = rowsFor(investor)
        assertEquals(3, rows.size)
        assertEquals(0L, pnlBetween(rows[0], rows[2]), "after settlement: 600 000 held + 400 000 paid out")
        assertEquals(0L, pnlBetween(rows[0], rows[1]), "while pending: the escrowed claim is still the investor's")
    }

    /**
     * Netting takes part of a pending redemption out of escrow early, paying that slice's USDC at
     * netting time; the rest waits for settlement. The escrowed claim must shrink by exactly the
     * netted slice, or that slice is counted twice (as cash and as a still-locked position).
     *
     * day1: request 400 000 (locked); 100 000 of it netted against a deposit for 100 000 USDC
     * day2: remaining 300 000 settles for 300 000 USDC
     */
    @Test
    fun `a partly netted pending redemption counts only its un-netted remainder as escrowed`() = runBlocking {
        val investor = investor()
        val counterpartyDepositor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L)

        priceAt(1, 1_000_000L)
        transferAt(1, investor, -400_000L)
        val proposalId = proposalSeq++
        insertRedemptionCreated(investor, proposalId, vtokenRaw = 400_000L, usdcExpectedRaw = 400_000L, ts = day(1))
        insertNettingEvent(
            depositor = counterpartyDepositor,
            redeemer = investor,
            depositProposalId = 1L,
            redemptionProposalId = proposalId,
            usdcAmountRaw = 100_000L,
            vtokenAmountRaw = 100_000L,
            vtokenPriceRaw = 1_000_000L,
            ts = day(1),
        )

        priceAt(2, 1_000_000L)
        insertRedemptionSettled(investor, proposalId, vtokenRaw = 300_000L, usdcPaidRaw = 300_000L, ts = day(2))

        recompute()

        val rows = rowsFor(investor)
        assertEquals(3, rows.size)
        assertEquals(900_000L, rows[1].vtokenBalanceRaw, "600 000 held + 300 000 still escrowed")
        assertEquals(0L, pnlBetween(rows[0], rows[1]), "while pending")
        assertEquals(600_000L, rows[2].vtokenBalanceRaw, "escrow released at settlement")
        assertEquals(0L, pnlBetween(rows[0], rows[2]), "after settlement")
    }

    /** A cancelled redemption returns its vTokens to the investor's account: no gap, no double count. */
    @Test
    fun `a cancelled redemption releases its escrow as the vTokens come back`() = runBlocking {
        val investor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L)

        priceAt(1, 1_000_000L)
        transferAt(1, investor, -400_000L)
        val proposalId = proposalSeq++
        insertRedemptionCreated(investor, proposalId, vtokenRaw = 400_000L, usdcExpectedRaw = 400_000L, ts = day(1))

        priceAt(2, 1_000_000L)
        transferAt(2, investor, 400_000L)
        insertRedemptionCancelled(investor, proposalId, ts = day(2))

        recompute()

        val rows = rowsFor(investor)
        assertEquals(listOf(1_000_000L, 1_000_000L, 1_000_000L), rows.map { it.vtokenBalanceRaw })
        assertEquals(0L, pnlBetween(rows[0], rows[2]))
    }

    /**
     * deposit_event holds every vault's rows. Before the flow queries were scoped, an investor
     * who also deposited into a second vault had that deposit subtracted from this vault's PnL,
     * reporting a loss the size of the other vault's deposit.
     */
    @Test
    fun `a deposit into another vault does not move this vault's pnl`() = runBlocking {
        val investor = investor()
        val otherVault = "1111111111111111111111111111111X"

        insertPrice(1_000_000L, day(0))
        insertBalanceEvent(investor, "MINT", 1_000_000L, 1_000_000L, day(0))
        depositAt(0, investor, 1_000_000L)
        recompute()
        val before = rowsFor(investor).map { it.cumulativeDepositsSettledUsdcRaw }

        insertSettledDeposit(
            investor = investor,
            proposalId = proposalSeq++,
            usdcRaw = 5_000_000L,
            settledTs = day(0),
            vault = otherVault,
        )
        recompute()

        assertEquals(
            before,
            rowsFor(investor).map { it.cumulativeDepositsSettledUsdcRaw },
            "a deposit into $otherVault must not appear in $VAULT's cumulative deposits",
        )
    }

    @Test
    fun `vault operational holder is excluded from daily snapshots`() = runBlocking {
        val investor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L) // populates deposit_event.vault=VAULT for the exclusion query

        transferAt(0, VAULT, 200_000L)
        insertBalanceEvent(VAULT, "BURN", delta = -200_000L, post = 0L, ts = day(0))

        priceAt(1, 1_050_000L)

        recompute()

        assertEquals(2, rowsFor(investor).size)
        assertTrue(rowsForRaw(VAULT).isEmpty(), "vault address must never get its own pnl snapshot rows")
    }

    @Test
    fun `a settlement's own price counts on the settlement day even when its Clock lags the block time`() =
        runBlocking {
            // One SettleInvestment transaction mints the vTokens and emits the day's price. The
            // price event carries the program's Clock (16:18:46), the block one second later
            // (16:18:47) — as seen on devnet. The price must still be the investor's first NAV
            // point: it is the only price there is, so skipping it leaves no snapshot at all.
            val investor = investor()
            val blockTime = day(0).plusSeconds(1)
            val sig = "sig-settle-${investor.take(20)}"
            val slot = activitySlotSeq++
            insertRawTransactionWithBlockTime(sig, slot, blockTime)
            dsl.execute(
                """INSERT INTO vtoken_price_event
                   (signature, mint, price_raw, source_event_type, on_chain_timestamp, slot)
                   VALUES (?, ?, 1000000, 'SETTLEMENT', ?::timestamptz, ?)""",
                sig,
                MINT,
                day(0).toString(),
                slot,
            )
            dsl.execute(
                """INSERT INTO vtoken_balance_event
                   (signature, slot, mint, owner, event_type, delta_raw, post_balance_raw)
                   VALUES (?, ?, ?, ?, 'MINT', 1000000, 1000000)""",
                sig,
                slot,
                MINT,
                investor,
            )

            recompute()

            val rows = rowsFor(investor)
            assertEquals(1, rows.size, "the settlement day's NAV point must produce a snapshot")
            assertRow(rows[0], day = 0, balance = 1_000_000L, price = 1_000_000L, value = 1_000_000L)
        }

    @Test
    fun `a day the oracle priced is valued at its NAV, not at a later settlement's price`() = runBlocking {
        val investor = investor()

        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        // Day 1: the oracle posts the NAV, then a settlement executes within tolerance of it.
        insertPrice(ORACLE_NAV, day(1).minusHours(2), sourceEventType = ChainlinkPriceDecoder.SOURCE_EVENT_TYPE)
        priceAt(1, SETTLEMENT_PRICE)
        // Day 2 has no oracle price, so day 1's NAV carries forward over the settlement's.
        priceAt(2, SETTLEMENT_PRICE)

        recompute()

        val rows = rowsFor(investor)
        assertRow(rows[1], day = 1, balance = 1_000_000L, price = ORACLE_NAV, value = ORACLE_NAV)
        assertRow(rows[2], day = 2, balance = 1_000_000L, price = ORACLE_NAV, value = ORACLE_NAV)
    }

    @Test
    fun `an investor settling after the oracle's NAV still gets that day's snapshot at the NAV`() = runBlocking {
        val investor = investor()

        insertPrice(ORACLE_NAV, day(0).minusHours(2), sourceEventType = ChainlinkPriceDecoder.SOURCE_EVENT_TYPE)
        // The investor's settlement lands after the oracle's price; its own price times the day.
        priceAt(0, SETTLEMENT_PRICE)
        mintAt(0, investor, 1_000_000L)

        recompute()

        val rows = rowsFor(investor)
        assertEquals(1, rows.size, "the settlement day must still produce a snapshot")
        assertRow(rows[0], day = 0, balance = 1_000_000L, price = ORACLE_NAV, value = ORACLE_NAV)
    }

    // ── Incremental recompute ────────────────────────────────────────────────

    @Test
    fun `a new price on the open day rebuilds only that day`() = runBlocking {
        val investor = investor()
        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L)
        priceAt(1, 1_010_000L)
        priceAt(2, 1_020_000L)
        recompute()
        val before = rowIdsByDate(investor)

        insertPrice(1_030_000L, day(2).plusHours(1))
        recompute()

        val after = rowIdsByDate(investor)
        assertEquals(before[day(0).toLocalDate()], after[day(0).toLocalDate()])
        assertEquals(before[day(1).toLocalDate()], after[day(1).toLocalDate()])
        assertNotEquals(before[day(2).toLocalDate()], after[day(2).toLocalDate()])
        assertRow(rowsFor(investor)[2], day = 2, balance = 1_000_000L, price = 1_030_000L, value = 1_030_000L)
        assertMatchesFullRebuild()
    }

    @Test
    fun `a new NAV day extends the series without rewriting earlier days`() = runBlocking {
        val investor = investor()
        val counterparty = investor()
        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L)
        priceAt(1, 1_050_000L)
        transferAt(1, investor, -400_000L)
        insertNettingEvent(counterparty, investor, 1L, 1L, 420_000L, 400_000L, 1_050_000L, day(1))
        priceAt(2, 1_060_000L)
        recompute()
        val before = rowIdsByDate(investor)

        priceAt(3, 1_070_000L)
        recompute()

        val after = rowIdsByDate(investor)
        assertEquals(before, after.filterKeys { it in before.keys })
        assertEquals(4, after.size)
        val last = rowsFor(investor).last()
        assertEquals(1_000_000L, last.cumulativeDepositsSettledUsdcRaw, "deposits before the rebuild still count")
        assertEquals(420_000L, last.cumulativeRedemptionsSettledUsdcRaw, "nettings before the rebuild still count")
        assertMatchesFullRebuild()
    }

    @Test
    fun `a back-dated balance event and deposit rebuild from their own date`() = runBlocking {
        val early = investor()
        val late = investor()
        priceAt(0, 1_000_000L)
        mintAt(0, early, 1_000_000L)
        (1L..4L).forEach { priceAt(it, 1_000_000L + it * 10_000L) }
        recompute()
        val before = rowIdsByDate(early)

        mintAt(2, late, 500_000L)
        depositAt(2, late, 505_000L)
        recompute()

        val after = rowIdsByDate(early)
        assertEquals(before[day(0).toLocalDate()], after[day(0).toLocalDate()])
        assertEquals(before[day(1).toLocalDate()], after[day(1).toLocalDate()])
        assertNotEquals(before[day(2).toLocalDate()], after[day(2).toLocalDate()])
        val lateRows = rowsFor(late)
        assertEquals(listOf(day(2), day(3), day(4)).map { it.toLocalDate() }, lateRows.map { it.snapshotDate })
        assertEquals(505_000L, lateRows.last().cumulativeDepositsSettledUsdcRaw)
        assertMatchesFullRebuild()
    }

    @Test
    fun `a redemption cancelled days later keeps its escrow until the cancellation`() = runBlocking {
        val investor = investor()
        val proposalId = proposalSeq++
        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        depositAt(0, investor, 1_000_000L)
        priceAt(1, 1_000_000L)
        transferAt(1, investor, -400_000L)
        insertRedemptionCreated(investor, proposalId, vtokenRaw = 400_000L, usdcExpectedRaw = 400_000L, ts = day(1))
        (2L..5L).forEach { priceAt(it, 1_000_000L) }
        recompute()
        val before = rowIdsByDate(investor)

        transferAt(4, investor, 400_000L)
        insertRedemptionCancelled(investor, proposalId, ts = day(4))
        recompute()

        val after = rowIdsByDate(investor)
        (0L..3L).forEach { assertEquals(before[day(it).toLocalDate()], after[day(it).toLocalDate()], "day $it") }
        assertEquals(List(6) { 1_000_000L }, rowsFor(investor).map { it.vtokenBalanceRaw })
        assertMatchesFullRebuild()
    }

    @Test
    fun `a partial rebuild carries the oracle NAV from before it, not a settlement's price`() = runBlocking {
        val investor = investor()
        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        insertPrice(ORACLE_NAV, day(1).minusHours(2), sourceEventType = ChainlinkPriceDecoder.SOURCE_EVENT_TYPE)
        priceAt(1, SETTLEMENT_PRICE)
        recompute()

        // Day 2 has only a settlement price, so the rebuild from day 2 must carry day 1's NAV.
        priceAt(2, SETTLEMENT_PRICE)
        recompute()

        assertRow(rowsFor(investor)[2], day = 2, balance = 1_000_000L, price = ORACLE_NAV, value = ORACLE_NAV)
        assertMatchesFullRebuild()
    }

    @Test
    fun `a repeated oracle price moved past midnight rebuilds the day it left`() = runBlocking {
        val investor = investor()
        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        val lateDay1 = day(1).withHour(23)
        oraclePrice(ORACLE_NAV, observedAt = lateDay1, blockTime = lateDay1.plusSeconds(5), slot = 1_000_001L)
        priceAt(2, SETTLEMENT_PRICE)
        recompute()
        assertEquals(3, rowsFor(investor).size)

        // Same price, observed on day 1 but landing in day 2's first block: the store moves the
        // day-1 row in place, so day 1 is left without a price.
        oraclePrice(
            ORACLE_NAV,
            observedAt = lateDay1.plusMinutes(59),
            blockTime = lateDay1.plusHours(1).plusMinutes(1),
            slot = 1_000_002L,
        )
        recompute()

        assertEquals(listOf(day(0), day(2)).map { it.toLocalDate() }, rowsFor(investor).map { it.snapshotDate })
        assertMatchesFullRebuild()
    }

    @Test
    fun `a missing projection version rebuilds every row`() = runBlocking {
        val investor = investor()
        priceAt(0, 1_000_000L)
        mintAt(0, investor, 1_000_000L)
        priceAt(1, 1_010_000L)
        recompute()
        val before = rowIdsByDate(investor)

        dsl.execute("DELETE FROM projector_source_cursor WHERE source_table = '__projection_version'")
        recompute()

        val after = rowIdsByDate(investor)
        assertEquals(before.keys, after.keys)
        before.forEach { (date, id) -> assertNotEquals(id, after[date], "$date") }
    }

    // ── assertions / helpers ─────────────────────────────────────────────────

    private fun assertRow(
        row: InvestorPnlDailySnapshotRecord,
        day: Long,
        balance: Long,
        price: Long,
        value: Long,
    ) {
        assertEquals(day(day).toLocalDate(), row.snapshotDate, "snapshot_date")
        assertEquals(balance, row.vtokenBalanceRaw, "vtoken_balance_raw")
        assertEquals(price, row.priceRaw, "price_raw")
        assertEquals(value, row.valueUsdcRaw, "value_usdc_raw")
    }

    private fun pnlBetween(start: InvestorPnlDailySnapshotRecord, end: InvestorPnlDailySnapshotRecord): Long =
        (end.valueUsdcRaw!! - start.valueUsdcRaw!!) +
            (end.cumulativeRedemptionsSettledUsdcRaw!! - start.cumulativeRedemptionsSettledUsdcRaw!!) -
            (end.cumulativeDepositsSettledUsdcRaw!! - start.cumulativeDepositsSettledUsdcRaw!!)

    private fun rowIdsByDate(investor: String) = rowsFor(investor).associate { it.snapshotDate to it.id!! }

    /** The rows the incremental recomputes left behind equal a rebuild from scratch. */
    private fun assertMatchesFullRebuild() {
        fun contents() = dsl.select(
            snapshotTable.INVESTOR,
            snapshotTable.SNAPSHOT_DATE,
            snapshotTable.VTOKEN_BALANCE_RAW,
            snapshotTable.PRICE_RAW,
            snapshotTable.VALUE_USDC_RAW,
            snapshotTable.CUMULATIVE_DEPOSITS_SETTLED_USDC_RAW,
            snapshotTable.CUMULATIVE_REDEMPTIONS_SETTLED_USDC_RAW,
        )
            .from(snapshotTable)
            .where(snapshotTable.VTOKEN_MINT.eq(PublicKey.fromBase58Encoded(MINT)))
            .orderBy(snapshotTable.INVESTOR, snapshotTable.SNAPSHOT_DATE)
            .fetch()
            .map { it.intoList() }

        val incremental = contents()
        dsl.execute("TRUNCATE projector_source_cursor")
        recompute()
        assertEquals(contents(), incremental)
    }

    private fun recompute() = runBlocking {
        InvestorPnlDbStore(dataSource).recomputeForMint(
            processorName = "investor-pnl-db-store-integration-test",
            vault = VAULT,
            mint = MINT,
        )
    }

    private fun rowsFor(investor: String): List<InvestorPnlDailySnapshotRecord> = rowsForRaw(investor)

    private fun rowsForRaw(pubkey: String): List<InvestorPnlDailySnapshotRecord> = dsl.selectFrom(snapshotTable)
        .where(snapshotTable.INVESTOR.eq(PublicKey.fromBase58Encoded(pubkey)))
        .and(snapshotTable.VTOKEN_MINT.eq(PublicKey.fromBase58Encoded(MINT)))
        .orderBy(snapshotTable.SNAPSHOT_DATE)
        .fetch()

    // ── raw inserts ──────────────────────────────────────────────────────────

    private fun insertIndexedActivity(sig: String, ts: OffsetDateTime): Long = dsl.fetchOne(
        """INSERT INTO raw_transaction
           (signature, slot, order_in_slot, tx_data, metadata, succeeded, created_at)
           VALUES (?, ?, 0, ?::bytea, ?::jsonb, true, ?::timestamptz)
           RETURNING id""",
        sig,
        activitySlotSeq++,
        "\\x00",
        "{}",
        ts.toString(),
    )!!.get(0, Long::class.java)!!

    /** A succeeded raw_transaction carrying the on-chain time, as ingestion writes it. */
    private fun insertRawTransactionWithBlockTime(sig: String, slot: Long, ts: OffsetDateTime) {
        dsl.execute(
            """INSERT INTO raw_transaction
               (signature, slot, order_in_slot, tx_data, metadata, succeeded, block_time)
               VALUES (?, ?, 0, ?::bytea, ?::jsonb, true, ?::timestamptz)
               ON CONFLICT (signature) DO NOTHING""",
            sig,
            slot,
            "\\x00",
            "{}",
            ts.toString(),
        )
    }

    private fun insertPrice(
        priceRaw: Long,
        ts: OffsetDateTime,
        slot: Long = ts.toEpochSecond(),
        sourceEventType: String = "SETTLEMENT",
    ) {
        val signature = "sig-price-$slot-${proposalSeq++}"
        dsl.execute(
            """INSERT INTO vtoken_price_event
               (signature, mint, price_raw, source_event_type, on_chain_timestamp, slot)
               VALUES (?, ?, ?, ?, ?::timestamptz, ?)""",
            signature,
            MINT,
            priceRaw,
            sourceEventType,
            ts.toString(),
            slot,
        )
    }

    /** An oracle price written by the production store, which moves a same-day repeat in place. */
    private fun oraclePrice(
        priceRaw: Long,
        observedAt: OffsetDateTime,
        blockTime: OffsetDateTime,
        slot: Long,
    ) {
        val signature = "sig-oracle-$slot"
        insertRawTransactionWithBlockTime(signature, slot, blockTime)
        val event = VTokenPriceEvent(
            mint = PublicKey.fromBase58Encoded(MINT),
            priceRaw = priceRaw,
            sourceEventType = ChainlinkPriceDecoder.SOURCE_EVENT_TYPE,
            activityId = slot,
            signature = signature,
            slot = slot,
            timestampSeconds = observedAt.toEpochSecond(),
        )
        VTokenPriceEventDbStore(dataSource).upsert(listOf(event), dsl)
    }

    private fun insertBalanceEvent(
        owner: String,
        eventType: String,
        delta: Long,
        post: Long,
        ts: OffsetDateTime,
        slot: Long = activitySlotSeq++,
    ) {
        val sig = "sig-bal-${owner.take(20)}-$slot-${proposalSeq++}"
        // The transaction first: production reads the event's time from here, because
        // VTokenBalanceChangeDecoder hardcodes blockTime = null and nothing backfills
        // vtoken_balance_event.on_chain_timestamp. Leaving that column NULL below is the point —
        // a test that sets it cannot tell a working projector from a silent one.
        insertRawTransactionWithBlockTime(sig, slot, ts)
        dsl.execute(
            """INSERT INTO vtoken_balance_event
               (signature, slot, mint, owner, event_type, delta_raw, post_balance_raw)
               VALUES (?, ?, ?, ?, CAST(? AS vtoken_balance_event_type), ?, ?)""",
            sig,
            slot,
            MINT,
            owner,
            eventType,
            delta,
            post,
        )
    }

    private fun insertSettledDeposit(
        investor: String,
        proposalId: Long,
        usdcRaw: Long,
        settledTs: OffsetDateTime,
        createdTs: OffsetDateTime = settledTs,
        vault: String = VAULT,
    ) {
        val createSig = "sig-dep-c-${investor.take(15)}-$vault-$proposalId"
        val settleSig = "sig-dep-s-${investor.take(15)}-$vault-$proposalId"
        val createActId = insertIndexedActivity(createSig, createdTs)
        val settleActId = insertIndexedActivity(settleSig, settledTs)

        dsl.execute(
            """INSERT INTO deposit_event
               (vault, investor, proposal_id, usdc_amount_raw,
                created_activity_id, created_signature, created_slot,
                on_chain_deposit_timestamp, indexer_deposit_timestamp,
                settled_activity_id, settled_signature, settled_slot,
                settled_vtokens_minted_raw, investment_settled_fee_profit_raw,
                on_chain_settlement_timestamp, indexer_settlement_timestamp)
               VALUES (?, ?, ?, ?,
                ?, ?, ?,  ?::timestamptz, NOW(),
                ?, ?, ?, ?, ?,  ?::timestamptz, NOW())""",
            vault,
            investor,
            proposalId,
            usdcRaw,
            createActId,
            createSig,
            createdTs.toEpochSecond(),
            createdTs.toString(),
            settleActId,
            settleSig,
            settledTs.toEpochSecond(),
            usdcRaw,
            0L,
            settledTs.toString(),
        )
    }

    private fun insertRedemptionCreated(
        investor: String,
        proposalId: Long,
        vtokenRaw: Long,
        usdcExpectedRaw: Long,
        ts: OffsetDateTime,
    ) {
        val sig = "sig-red-c-${investor.take(15)}-$proposalId"
        val actId = insertIndexedActivity(sig, ts)
        dsl.execute(
            """INSERT INTO redemption_event
               (vault, investor, proposal_id, vtoken_amount_raw, usdc_expected_raw,
                created_activity_id, created_signature, created_slot,
                on_chain_created_timestamp, indexer_created_timestamp)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::timestamptz, NOW())""",
            VAULT,
            investor,
            proposalId,
            vtokenRaw,
            usdcExpectedRaw,
            actId,
            sig,
            ts.toEpochSecond(),
            ts.toString(),
        )
    }

    private fun insertRedemptionSettled(
        investor: String,
        proposalId: Long,
        vtokenRaw: Long,
        usdcPaidRaw: Long,
        ts: OffsetDateTime,
    ) {
        val sig = "sig-red-s-${investor.take(15)}-$proposalId"
        val actId = insertIndexedActivity(sig, ts)
        dsl.execute(
            """UPDATE redemption_event SET
                 settled_activity_id = ?, settled_signature = ?, settled_slot = ?,
                 on_chain_settled_timestamp = ?::timestamptz, indexer_settled_timestamp = NOW(),
                 settled_vtokens_burned_raw = ?, settled_usdc_paid_raw = ?,
                 settled_vtoken_price_raw = ?, redemption_settled_exit_fee_raw = 0
               WHERE vault = ? AND investor = ? AND proposal_id = ?""",
            actId,
            sig,
            ts.toEpochSecond(),
            ts.toString(),
            vtokenRaw,
            usdcPaidRaw,
            1_000_000L,
            VAULT,
            investor,
            proposalId,
        )
    }

    private fun insertRedemptionCancelled(investor: String, proposalId: Long, ts: OffsetDateTime) {
        val sig = "sig-red-x-${investor.take(15)}-$proposalId"
        val actId = insertIndexedActivity(sig, ts)
        dsl.execute(
            """UPDATE redemption_event SET
                 cancelled_activity_id = ?, cancelled_signature = ?, cancelled_slot = ?,
                 on_chain_cancelled_timestamp = ?::timestamptz, indexer_cancelled_timestamp = NOW()
               WHERE vault = ? AND investor = ? AND proposal_id = ?""",
            actId,
            sig,
            ts.toEpochSecond(),
            ts.toString(),
            VAULT,
            investor,
            proposalId,
        )
    }

    private fun insertNettingEvent(
        depositor: String,
        redeemer: String,
        depositProposalId: Long,
        redemptionProposalId: Long,
        usdcAmountRaw: Long,
        vtokenAmountRaw: Long,
        vtokenPriceRaw: Long,
        ts: OffsetDateTime,
        slot: Long = ts.toEpochSecond(),
    ) {
        val sig = "sig-net-${depositor.take(10)}-${redeemer.take(10)}-$slot-${proposalSeq++}"
        dsl.execute(
            """INSERT INTO netting_event
               (signature, slot, vault, depositor, redeemer,
                deposit_proposal_id, redemption_proposal_id,
                usdc_amount_raw, vtoken_amount_raw, vtoken_price_raw,
                deposit_settled, redemption_settled, on_chain_timestamp)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, false, false, ?::timestamptz)""",
            sig,
            slot,
            VAULT,
            depositor,
            redeemer,
            depositProposalId,
            redemptionProposalId,
            usdcAmountRaw,
            vtokenAmountRaw,
            vtokenPriceRaw,
            ts.toString(),
        )
    }
}
