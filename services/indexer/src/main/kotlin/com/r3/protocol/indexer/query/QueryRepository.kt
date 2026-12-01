package com.r3.protocol.indexer.query

import com.r3.protocol.indexer.derive.handlers.price.DailyNav
import com.r3.protocol.indexer.jooq.tables.CuratorBatchSnapshotMembers.Companion.CURATOR_BATCH_SNAPSHOT_MEMBERS
import com.r3.protocol.indexer.jooq.tables.CuratorProposalState.Companion.CURATOR_PROPOSAL_STATE
import com.r3.protocol.indexer.jooq.tables.DepositEvent.Companion.DEPOSIT_EVENT
import com.r3.protocol.indexer.jooq.tables.InvestorPnlDailySnapshot.Companion.INVESTOR_PNL_DAILY_SNAPSHOT
import com.r3.protocol.indexer.jooq.tables.NettingDepositAggregate.Companion.NETTING_DEPOSIT_AGGREGATE
import com.r3.protocol.indexer.jooq.tables.NettingRedemptionAggregate.Companion.NETTING_REDEMPTION_AGGREGATE
import com.r3.protocol.indexer.jooq.tables.RedemptionEvent.Companion.REDEMPTION_EVENT
import com.r3.protocol.indexer.jooq.tables.VaultEmergencyEvent.Companion.VAULT_EMERGENCY_EVENT
import com.r3.protocol.indexer.jooq.tables.VaultWhitelistEvent.Companion.VAULT_WHITELIST_EVENT
import com.r3.protocol.indexer.jooq.tables.VtokenBalanceEvent.Companion.VTOKEN_BALANCE_EVENT
import com.r3.protocol.indexer.jooq.tables.VtokenPriceEvent
import com.r3.protocol.indexer.jooq.tables.records.InvestorPnlDailySnapshotRecord
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.jooq.Condition
import org.jooq.DSLContext
import org.jooq.Field
import org.jooq.Record
import org.jooq.SQLDialect
import org.jooq.Table
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey
import java.time.LocalDate

/** Number of rows the daily-PnL lookback query fetches — covers the largest supported window (365 calendar days). */
private const val PNL_WINDOW_LOOKBACK_ROW_LIMIT = 400

/**
 * How to pick the "start" row of an [InvestorPnlDailySeriesDto] window relative to the investor's
 * most recent daily snapshot ("end").
 */
sealed class PnlWindowSpec(val label: String) {
    /** Start = the snapshot exactly [days] daily-snapshot rows before "end" (i.e. [days] business days back). */
    class BusinessDaysBack(label: String, val days: Int) : PnlWindowSpec(label)

    /** Start = the most recent snapshot at or before ("end" date minus [days] calendar days). */
    class CalendarDaysBack(label: String, val days: Int) : PnlWindowSpec(label)

    companion object {
        val LAST_5_BUSINESS_DAYS = BusinessDaysBack("last_5_business_days", days = 5)
        val LAST_30_CALENDAR_DAYS = CalendarDaysBack("last_30_calendar_days", days = 30)
        val LAST_365_CALENDAR_DAYS = CalendarDaysBack("last_365_calendar_days", days = 365)
    }
}

/**
 * Query repository for indexer REST API.
 */
@Suppress("LargeClass")
class QueryRepository(private val dataSource: HikariDataSource) {

    private fun createContext(): DSLContext = DSL.using(dataSource, SQLDialect.POSTGRES)

    private fun formatDate(value: Any?): String? = when (value) {
        null -> null
        is java.time.OffsetDateTime -> value.toInstant().toString()
        is java.time.LocalDateTime -> value.toString()
        is java.time.LocalDate -> value.toString()
        is java.time.Instant -> value.toString()
        is java.sql.Timestamp -> value.toInstant().toString()
        else -> value.toString()
    }

    private fun <R : Record> filteredTotal(ctx: DSLContext, table: Table<R>, condition: Condition?): Long {
        val count = ctx.selectCount().from(table)
        if (condition != null) {
            count.where(condition)
        }
        return count.fetchOne(0, Long::class.java) ?: 0L
    }

    private data class InvestorSummaryTables(
        val deposit: Table<out Record>,
        val redemption: Table<out Record>,
    )

    private data class DepositSummaryFields(
        val investor: Field<PublicKey?>,
        val totalInvestedRaw: Field<Long>,
        val pendingDepositsRaw: Field<Long>,
        val totalSettledDepositRaw: Field<Long>,
        val totalMintedVtokensRaw: Field<Long>,
    )

    private data class RedemptionSummaryFields(
        val investor: Field<PublicKey?>,
        val totalRequestedRaw: Field<Long>,
        val pendingRaw: Field<Long>,
        val totalRedeemedRaw: Field<Long>,
    )

    private data class InvestorSummaryFields(
        val deposit: DepositSummaryFields,
        val redemption: RedemptionSummaryFields,
        val summaryInvestor: Field<PublicKey?>,
        val totalInvestedOrder: Field<Long>,
    )

    suspend fun getDepositsWithPagination(
        limit: Int,
        offset: Int,
        includeSettled: Boolean?,
        investor: String? = null,
    ): Pair<Long, List<DepositEventDto>> {
        return withContext(Dispatchers.IO) {
            val ctx = createContext()
            val condition = depositCondition(includeSettled, investor)
            val nda = NETTING_DEPOSIT_AGGREGATE.`as`("nda")
            val nettedUsdcRaw = DSL.coalesce(nda.NETTED_USDC_RAW, 0L).`as`("netted_usdc_raw")
            val baseQuery = ctx.select(*DEPOSIT_EVENT.fields(), nettedUsdcRaw)
                .from(DEPOSIT_EVENT)
                .leftJoin(nda)
                .on(nda.VAULT.eq(DEPOSIT_EVENT.VAULT))
                .and(nda.DEPOSITOR.eq(DEPOSIT_EVENT.INVESTOR))
                .and(nda.DEPOSIT_PROPOSAL_ID.eq(DEPOSIT_EVENT.PROPOSAL_ID))
            val query = if (condition == null) baseQuery else baseQuery.where(condition)
            val total = filteredTotal(ctx, DEPOSIT_EVENT, condition)

            val items = query
                .orderBy(DEPOSIT_EVENT.CREATED_ACTIVITY_ID.desc())
                .limit(limit)
                .offset(offset)
                .fetch { record ->
                    val usdcAmountRaw = record[DEPOSIT_EVENT.USDC_AMOUNT_RAW]!!
                    val nettedUsdcRaw = record.get("netted_usdc_raw", Long::class.java) ?: 0L
                    val isSettled = record[DEPOSIT_EVENT.SETTLED_ACTIVITY_ID] != null
                    val isRejected = record[DEPOSIT_EVENT.REJECTED_ACTIVITY_ID] != null
                    DepositEventDto(
                        id = record[DEPOSIT_EVENT.ID]!!.toString(),
                        investor = record[DEPOSIT_EVENT.INVESTOR]!!.toBase58(),
                        proposalId = record[DEPOSIT_EVENT.PROPOSAL_ID]!!,
                        batchSnapshotId = record[DEPOSIT_EVENT.BATCH_SNAPSHOT_ID],
                        usdcAmountRaw = usdcAmountRaw,
                        settledVtokensMintedRaw = record[DEPOSIT_EVENT.SETTLED_VTOKENS_MINTED_RAW],
                        investmentSettledFeeProfitRaw = record[DEPOSIT_EVENT.INVESTMENT_SETTLED_FEE_PROFIT_RAW],
                        createdActivityId = record[DEPOSIT_EVENT.CREATED_ACTIVITY_ID]?.toString(),
                        settledActivityId = record[DEPOSIT_EVENT.SETTLED_ACTIVITY_ID]?.toString(),
                        createdSignature = record[DEPOSIT_EVENT.CREATED_SIGNATURE],
                        settledSignature = record[DEPOSIT_EVENT.SETTLED_SIGNATURE],
                        onChainDepositTimestamp = formatDate(record[DEPOSIT_EVENT.ON_CHAIN_DEPOSIT_TIMESTAMP]),
                        onChainSettlementTimestamp = formatDate(record[DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP]),
                        indexerDepositTimestamp = formatDate(record[DEPOSIT_EVENT.INDEXER_DEPOSIT_TIMESTAMP]),
                        indexerSettlementTimestamp = formatDate(record[DEPOSIT_EVENT.INDEXER_SETTLEMENT_TIMESTAMP]),
                        nettedUsdcRaw = nettedUsdcRaw,
                        remainingUsdcRaw = if (isSettled || isRejected) 0L else (usdcAmountRaw - nettedUsdcRaw),
                        settled = isSettled,
                        rejected = isRejected,
                    )
                }

            Pair(total, items)
        }
    }

    suspend fun getRedemptionsWithPagination(
        limit: Int,
        offset: Int,
        includeSettled: Boolean?,
        investor: String? = null,
    ): Pair<Long, List<RedemptionEventDto>> = withContext(Dispatchers.IO) {
        val ctx = createContext()
        val condition = redemptionCondition(includeSettled, investor)
        val nra = NETTING_REDEMPTION_AGGREGATE.`as`("nra")
        val nettedVtokensRaw = DSL.coalesce(nra.NETTED_VTOKENS_RAW, 0L).`as`("netted_vtokens_raw")
        val baseQuery = ctx.select(*REDEMPTION_EVENT.fields(), nettedVtokensRaw)
            .from(REDEMPTION_EVENT)
            .leftJoin(nra)
            .on(nra.VAULT.eq(REDEMPTION_EVENT.VAULT))
            .and(nra.REDEEMER.eq(REDEMPTION_EVENT.INVESTOR))
            .and(nra.REDEMPTION_PROPOSAL_ID.eq(REDEMPTION_EVENT.PROPOSAL_ID))
        val query = if (condition == null) baseQuery else baseQuery.where(condition)
        val total = filteredTotal(ctx, REDEMPTION_EVENT, condition)

        val items = query
            .orderBy(REDEMPTION_EVENT.CREATED_ACTIVITY_ID.desc())
            .limit(limit)
            .offset(offset)
            .fetch { record ->
                val vtokenAmountRaw = record[REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW]!!
                val nettedVtokensRaw = record.get("netted_vtokens_raw", Long::class.java) ?: 0L
                val isSettled = record[REDEMPTION_EVENT.SETTLED_ACTIVITY_ID] != null
                RedemptionEventDto(
                    id = record[REDEMPTION_EVENT.ID]!!.toString(),
                    investor = record[REDEMPTION_EVENT.INVESTOR]!!.toBase58(),
                    proposalId = record[REDEMPTION_EVENT.PROPOSAL_ID]!!,
                    batchSnapshotId = record[REDEMPTION_EVENT.BATCH_SNAPSHOT_ID],
                    vtokenAmountRaw = vtokenAmountRaw,
                    usdcExpectedRaw = record[REDEMPTION_EVENT.USDC_EXPECTED_RAW]!!,
                    settledVtokensBurnedRaw = record[REDEMPTION_EVENT.SETTLED_VTOKENS_BURNED_RAW],
                    settledUsdcPaidRaw = record[REDEMPTION_EVENT.SETTLED_USDC_PAID_RAW],
                    settledVtokenPriceRaw = record[REDEMPTION_EVENT.SETTLED_VTOKEN_PRICE_RAW],
                    redemptionSettledExitFeeRaw = record[REDEMPTION_EVENT.REDEMPTION_SETTLED_EXIT_FEE_RAW],
                    createdActivityId = record[REDEMPTION_EVENT.CREATED_ACTIVITY_ID]?.toString(),
                    settledActivityId = record[REDEMPTION_EVENT.SETTLED_ACTIVITY_ID]?.toString(),
                    createdSignature = record[REDEMPTION_EVENT.CREATED_SIGNATURE],
                    settledSignature = record[REDEMPTION_EVENT.SETTLED_SIGNATURE],
                    cancelledActivityId = record[REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID]?.toString(),
                    onChainCreatedTimestamp = formatDate(record[REDEMPTION_EVENT.ON_CHAIN_CREATED_TIMESTAMP]),
                    onChainSettledTimestamp = formatDate(record[REDEMPTION_EVENT.ON_CHAIN_SETTLED_TIMESTAMP]),
                    onChainCancelledTimestamp = formatDate(record[REDEMPTION_EVENT.ON_CHAIN_CANCELLED_TIMESTAMP]),
                    indexerCreatedTimestamp = formatDate(record[REDEMPTION_EVENT.INDEXER_CREATED_TIMESTAMP]),
                    indexerSettledTimestamp = formatDate(record[REDEMPTION_EVENT.INDEXER_SETTLED_TIMESTAMP]),
                    indexerCancelledTimestamp = formatDate(record[REDEMPTION_EVENT.INDEXER_CANCELLED_TIMESTAMP]),
                    nettedVtokensRaw = nettedVtokensRaw,
                    remainingVtokensRaw = if (isSettled) 0L else (vtokenAmountRaw - nettedVtokensRaw),
                    settled = isSettled,
                )
            }

        Pair(total, items)
    }

    suspend fun getInvestorSummaryTopN(limit: Int, offset: Int): List<InvestorSummaryDto> =
        withContext(Dispatchers.IO) {
            val ctx = createContext()
            val tables = InvestorSummaryTables(
                deposit = investorDepositSummary(ctx),
                redemption = investorRedemptionSummary(ctx),
            )
            val fields = investorSummaryFields(tables)
            fetchInvestorSummary(ctx, tables, fields, limit, offset)
        }

    private fun investorDepositSummary(ctx: DSLContext): Table<out Record> {
        val depositTable = DEPOSIT_EVENT

        return ctx.select(
            depositTable.INVESTOR.`as`("investor"),
            DSL.sum(depositTable.USDC_AMOUNT_RAW).`as`("total_invested_raw"),
            DSL.sum(
                DSL.`when`(
                    depositTable.ON_CHAIN_SETTLEMENT_TIMESTAMP.isNull
                        .and(depositTable.REJECTED_ACTIVITY_ID.isNull),
                    depositTable.USDC_AMOUNT_RAW,
                ).otherwise(0L)
            ).`as`("pending_deposits_raw"),
            DSL.sum(
                DSL.`when`(depositTable.ON_CHAIN_SETTLEMENT_TIMESTAMP.isNotNull, depositTable.USDC_AMOUNT_RAW)
                    .otherwise(0L)
            ).`as`("total_settled_deposit_raw"),
            DSL.sum(DSL.coalesce(depositTable.SETTLED_VTOKENS_MINTED_RAW, 0L)).`as`("total_minted_vtokens_raw")
        )
            .from(depositTable)
            .where(depositTable.REJECTED_ACTIVITY_ID.isNull)
            .groupBy(depositTable.INVESTOR)
            .asTable("deposit_summary")
    }

    private fun investorRedemptionSummary(ctx: DSLContext): Table<out Record> = ctx.select(
        REDEMPTION_EVENT.INVESTOR.`as`("investor"),
        DSL.sum(REDEMPTION_EVENT.USDC_EXPECTED_RAW).`as`("total_redemption_requested_raw"),
        DSL.sum(
            DSL.`when`(REDEMPTION_EVENT.SETTLED_ACTIVITY_ID.isNull, REDEMPTION_EVENT.USDC_EXPECTED_RAW)
                .otherwise(0L)
        ).`as`("pending_redemption_raw"),
        DSL.sum(DSL.coalesce(REDEMPTION_EVENT.SETTLED_USDC_PAID_RAW, 0L)).`as`("total_redeemed_raw"),
    )
        .from(REDEMPTION_EVENT)
        .where(REDEMPTION_EVENT.CANCELLED_ACTIVITY_ID.isNull)
        .groupBy(REDEMPTION_EVENT.INVESTOR)
        .asTable("redemption_summary")

    private fun investorSummaryFields(tables: InvestorSummaryTables): InvestorSummaryFields {
        val deposit = DepositSummaryFields(
            investor = tables.deposit.field("investor", DEPOSIT_EVENT.INVESTOR.dataType)!!,
            totalInvestedRaw = tables.deposit.field("total_invested_raw", Long::class.java)!!,
            pendingDepositsRaw = tables.deposit.field("pending_deposits_raw", Long::class.java)!!,
            totalSettledDepositRaw = tables.deposit.field("total_settled_deposit_raw", Long::class.java)!!,
            totalMintedVtokensRaw = tables.deposit.field("total_minted_vtokens_raw", Long::class.java)!!,
        )
        val redemption = RedemptionSummaryFields(
            investor = tables.redemption.field("investor", REDEMPTION_EVENT.INVESTOR.dataType)!!,
            totalRequestedRaw = tables.redemption.field("total_redemption_requested_raw", Long::class.java)!!,
            pendingRaw = tables.redemption.field("pending_redemption_raw", Long::class.java)!!,
            totalRedeemedRaw = tables.redemption.field("total_redeemed_raw", Long::class.java)!!,
        )
        val summaryInvestor = DSL.coalesce(deposit.investor, redemption.investor).`as`("investor")

        return InvestorSummaryFields(
            deposit = deposit,
            redemption = redemption,
            summaryInvestor = summaryInvestor,
            totalInvestedOrder = DSL.coalesce(deposit.totalInvestedRaw, 0L),
        )
    }

    private fun fetchInvestorSummary(
        ctx: DSLContext,
        tables: InvestorSummaryTables,
        fields: InvestorSummaryFields,
        limit: Int,
        offset: Int,
    ): List<InvestorSummaryDto> = ctx.select(
        fields.summaryInvestor,
        fields.deposit.totalInvestedRaw,
        fields.deposit.pendingDepositsRaw,
        fields.deposit.totalSettledDepositRaw,
        fields.deposit.totalMintedVtokensRaw,
        fields.redemption.totalRequestedRaw,
        fields.redemption.pendingRaw,
        fields.redemption.totalRedeemedRaw,
    )
        .from(tables.deposit)
        .fullOuterJoin(tables.redemption)
        .on(fields.redemption.investor.eq(fields.deposit.investor))
        .orderBy(fields.totalInvestedOrder.desc(), fields.summaryInvestor.asc())
        .limit(limit)
        .offset(offset)
        .fetch { record -> record.toInvestorSummaryDto(fields) }

    private fun Record.toInvestorSummaryDto(fields: InvestorSummaryFields): InvestorSummaryDto = InvestorSummaryDto(
        investor = this[fields.summaryInvestor]!!.toBase58(),
        totalInvestedRaw = this[fields.deposit.totalInvestedRaw] ?: 0L,
        pendingDepositsRaw = this[fields.deposit.pendingDepositsRaw] ?: 0L,
        totalSettledDepositRaw = this[fields.deposit.totalSettledDepositRaw] ?: 0L,
        totalMintedVtokensRaw = this[fields.deposit.totalMintedVtokensRaw] ?: 0L,
        totalRedemptionRequestedRaw = this[fields.redemption.totalRequestedRaw] ?: 0L,
        pendingRedemptionRaw = this[fields.redemption.pendingRaw] ?: 0L,
        totalRedeemedRaw = this[fields.redemption.totalRedeemedRaw] ?: 0L,
    )

    /**
     * Every daily snapshot in an investor's window, ascending by date — one row per NAV date, not
     * just its start/end (a caller wanting the simple point-to-point PnL this used to return
     * instead can compute it from the first and last point: `(last.value - first.value) +
     * (last.cumulativeRedemptions - first.cumulativeRedemptions) - (last.cumulativeDeposits -
     * first.cumulativeDeposits)`, no time-weighting needed since the vault prices its vToken once
     * a day).
     *
     * [windowSpec] picks which rows `points` covers, relative to the investor's most recent daily
     * snapshot ("end"); if fewer rows exist than the window calls for, it clamps to the investor's
     * earliest available snapshot instead of failing outright. [InvestorPnlDailySeriesDto.windows]
     * covers all three supported windows regardless of [windowSpec] — see [windowSummary] for why
     * that (rather than a caller re-deriving its own window summaries from `points`) is the point.
     * Returns null only when there are no snapshots at all. A single snapshot (an investor's first
     * NAV date) still comes back as a one-point series, so the UI can draw the new position instead
     * of an empty chart; every window summary is then `available = false`, having no start to
     * measure from.
     */
    suspend fun getInvestorPnlDaily(
        investor: String,
        mint: String,
        windowSpec: PnlWindowSpec,
    ): InvestorPnlDailySeriesDto? = withContext(Dispatchers.IO) {
        val ctx = createContext()
        val investorKey = PublicKey.fromBase58Encoded(investor)
        val mintKey = PublicKey.fromBase58Encoded(mint)

        // Descending (most recent first): the window's "end" is always rows[0], and clamping
        // below picks the "start" as an index counting back from it.
        val rows = ctx.selectFrom(INVESTOR_PNL_DAILY_SNAPSHOT)
            .where(INVESTOR_PNL_DAILY_SNAPSHOT.INVESTOR.eq(investorKey))
            .and(INVESTOR_PNL_DAILY_SNAPSHOT.VTOKEN_MINT.eq(mintKey))
            .orderBy(INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE.desc())
            .limit(PNL_WINDOW_LOOKBACK_ROW_LIMIT)
            .fetch()
        if (rows.isEmpty()) return@withContext null

        val endDate = rows.first()[INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE]!!
        val startIndex = windowStartIndex(rows, windowSpec, endDate)

        InvestorPnlDailySeriesDto(
            investor = investor,
            mint = mint,
            window = windowSpec.label,
            windows = InvestorPnlWindowsDto(
                last5BusinessDays = windowSummary(rows, PnlWindowSpec.LAST_5_BUSINESS_DAYS, endDate),
                last30Days = windowSummary(rows, PnlWindowSpec.LAST_30_CALENDAR_DAYS, endDate),
                last365Days = windowSummary(rows, PnlWindowSpec.LAST_365_CALENDAR_DAYS, endDate),
            ),
            points = rows.subList(0, startIndex + 1).asReversed().map { row ->
                InvestorPnlDailyPointDto(
                    date = row[INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE]!!.toString(),
                    valueUsdcRaw = row[INVESTOR_PNL_DAILY_SNAPSHOT.VALUE_USDC_RAW]!!,
                    cumulativeDepositsSettledUsdcRaw =
                    row[INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_DEPOSITS_SETTLED_USDC_RAW]!!,
                    cumulativeRedemptionsSettledUsdcRaw =
                    row[INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_REDEMPTIONS_SETTLED_USDC_RAW]!!,
                )
            },
        )
    }

    /**
     * Where "start row for a window" is decided — shared by [getInvestorPnlDaily]'s own `points`
     * clamping and by [windowSummary], so there is exactly one implementation of this rule on the
     * indexer side (and, now that [windowSummary] exists, exactly one implementation anywhere —
     * see that function's doc).
     */
    private fun windowStartIndex(
        rows: List<InvestorPnlDailySnapshotRecord>,
        windowSpec: PnlWindowSpec,
        endDate: LocalDate,
    ): Int = when (windowSpec) {
        is PnlWindowSpec.BusinessDaysBack ->
            if (windowSpec.days in rows.indices) windowSpec.days else rows.lastIndex

        is PnlWindowSpec.CalendarDaysBack -> {
            val cutoff = endDate.minusDays(windowSpec.days.toLong())
            rows.indexOfFirst { it[INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE]!! <= cutoff }
                .takeIf { it >= 0 } ?: rows.lastIndex
        }
    }

    /**
     * One window's start/end/pnl summary, computed from the same [rows] [getInvestorPnlDaily]
     * already fetched. This used to be something corda-rr computed itself, client-side, from the
     * raw daily points — reimplementing the 5-business-day and 30-day window rules independently
     * in TypeScript. The two implementations agreed, but nothing kept them agreeing: a change to
     * either one (a date-library swap, an off-by-one "fix") could silently diverge from the other.
     * Computing it once, here, removes the second implementation instead of just testing that the
     * two currently match.
     */
    private fun windowSummary(
        rows: List<InvestorPnlDailySnapshotRecord>,
        spec: PnlWindowSpec,
        endDate: LocalDate,
    ): InvestorPnlWindowSummaryDto {
        val startIndex = windowStartIndex(rows, spec, endDate)
        if (startIndex == 0) return InvestorPnlWindowSummaryDto(available = false)

        val start = rows[startIndex]
        val end = rows[0]
        val startDeposits = start[INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_DEPOSITS_SETTLED_USDC_RAW]!!
        val endDeposits = end[INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_DEPOSITS_SETTLED_USDC_RAW]!!
        val startRedemptions = start[INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_REDEMPTIONS_SETTLED_USDC_RAW]!!
        val endRedemptions = end[INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_REDEMPTIONS_SETTLED_USDC_RAW]!!
        val startValue = start[INVESTOR_PNL_DAILY_SNAPSHOT.VALUE_USDC_RAW]!!
        val endValue = end[INVESTOR_PNL_DAILY_SNAPSHOT.VALUE_USDC_RAW]!!

        return InvestorPnlWindowSummaryDto(
            available = true,
            startDate = start[INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE]!!.toString(),
            endDate = end[INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE]!!.toString(),
            startValueUsdcRaw = startValue,
            endValueUsdcRaw = endValue,
            depositsSettledUsdcRaw = endDeposits - startDeposits,
            redemptionsSettledUsdcRaw = endRedemptions - startRedemptions,
            pnlUsdcRaw = (endValue - startValue) + (endRedemptions - startRedemptions) - (endDeposits - startDeposits),
        )
    }

    /** The vToken's NAV per UTC day, oldest first, valued by the same rule as the PnL projector. */
    suspend fun getVTokenDailyNav(mint: PublicKey): VTokenDailyNavResponse = withContext(Dispatchers.IO) {
        VTokenDailyNavResponse(
            mint = mint.toBase58(),
            items = DailyNav.load(createContext(), mint).map { nav ->
                VTokenDailyNavDto(
                    date = nav.date.toString(),
                    priceRaw = nav.priceRaw,
                    sourceEventType = nav.sourceEventType,
                    timestamp = nav.ts.toInstant().toString(),
                )
            },
        )
    }

    suspend fun getVTokenPriceEventsWithPagination(
        limit: Int,
        offset: Int,
        mint: PublicKey?,
    ): Pair<Long, List<VTokenPriceEventDto>> {
        return withContext(Dispatchers.IO) {
            val ctx = createContext()
            val priceTable = VtokenPriceEvent.VTOKEN_PRICE_EVENT

            val condition = mint?.let { priceTable.MINT.eq(it) }

            val countQuery = ctx.selectCount().from(priceTable)
            if (condition != null) countQuery.where(condition)
            val total = countQuery.fetchOne(0, Long::class.java) ?: 0L

            val dataQuery = ctx.selectFrom(priceTable)
            if (condition != null) dataQuery.where(condition)
            val items = dataQuery
                .orderBy(priceTable.ON_CHAIN_TIMESTAMP.desc(), priceTable.ID.desc())
                .limit(limit)
                .offset(offset)
                .fetch { record ->
                    VTokenPriceEventDto(
                        id = record[priceTable.ID].toString(),
                        mint = record[priceTable.MINT]!!.toBase58(),
                        priceRaw = record[priceTable.PRICE_RAW]!!,
                        sourceEventType = record[priceTable.SOURCE_EVENT_TYPE]!!,
                        signature = record[priceTable.SIGNATURE],
                        slot = record[priceTable.SLOT],
                        onChainTimestamp = formatDate(record[priceTable.ON_CHAIN_TIMESTAMP]),
                        indexerUpdatedAt = formatDate(record[priceTable.INDEXER_UPDATED_AT]),
                    )
                }

            Pair(total, items)
        }
    }

    suspend fun getVTokenOwnerFinalBalancesWithPagination(
        limit: Int,
        offset: Int,
        mint: String,
        orderBy: VTokenBalanceOrderBy = VTokenBalanceOrderBy.ID,
    ): Pair<Long, List<VTokenOwnerFinalBalanceDto>> = withContext(Dispatchers.IO) {
        val ctx = createContext()
        val mintPublicKey = PublicKey.fromBase58Encoded(mint)

        val total = ctx.select(DSL.countDistinct(VTOKEN_BALANCE_EVENT.OWNER))
            .from(VTOKEN_BALANCE_EVENT)
            .where(VTOKEN_BALANCE_EVENT.MINT.eq(mintPublicKey))
            .fetchOne(0, Long::class.java) ?: 0L

        val ranked = latestVTokenBalancesPerOwnerTable(ctx, mintPublicKey)
        val query = ctx.select(
            ranked.field(VTOKEN_BALANCE_EVENT.OWNER)!!,
            ranked.field(VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW)!!,
            ranked.field(VTOKEN_BALANCE_EVENT.SIGNATURE)!!,
            ranked.field(VTOKEN_BALANCE_EVENT.SLOT)!!,
            ranked.field(VTOKEN_BALANCE_EVENT.ON_CHAIN_TIMESTAMP)!!,
            ranked.field(VTOKEN_BALANCE_EVENT.INDEXER_UPDATED_AT)!!,
        )
            .from(ranked)
            .where(ranked.field(ROW_NUMBER_ALIAS, Int::class.java)!!.eq(1))

        when (orderBy) {
            VTokenBalanceOrderBy.BALANCE_ASC -> query.orderBy(
                ranked.field(VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW)!!.asc()
            )

            VTokenBalanceOrderBy.BALANCE_DESC -> query.orderBy(
                ranked.field(VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW)!!.desc()
            )

            VTokenBalanceOrderBy.UPDATED_ASC -> query.orderBy(
                ranked.field(VTOKEN_BALANCE_EVENT.INDEXER_UPDATED_AT)!!.asc()
            )

            VTokenBalanceOrderBy.UPDATED_DESC -> query.orderBy(
                ranked.field(VTOKEN_BALANCE_EVENT.INDEXER_UPDATED_AT)!!.desc()
            )

            VTokenBalanceOrderBy.ID -> query.orderBy(ranked.field(VTOKEN_BALANCE_EVENT.OWNER)!!.asc())
        }

        val items = query
            .limit(limit)
            .offset(offset)
            .fetch { record ->
                VTokenOwnerFinalBalanceDto(
                    owner = record[VTOKEN_BALANCE_EVENT.OWNER]!!.toBase58(),
                    postBalanceRaw = record[VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW] ?: 0L,
                    signature = record[VTOKEN_BALANCE_EVENT.SIGNATURE]!!,
                    slot = record[VTOKEN_BALANCE_EVENT.SLOT] ?: 0L,
                    onChainTimestamp = formatDate(record[VTOKEN_BALANCE_EVENT.ON_CHAIN_TIMESTAMP]),
                    indexerUpdatedAt = formatDate(record[VTOKEN_BALANCE_EVENT.INDEXER_UPDATED_AT]),
                )
            }

        Pair(total, items)
    }

    suspend fun getVTokenOwnerBalance(mint: String, owner: String): VTokenOwnerFinalBalanceDto? =
        withContext(Dispatchers.IO) {
            val ctx = createContext()
            val mintPublicKey = PublicKey.fromBase58Encoded(mint)
            val ranked = latestVTokenBalancesPerOwnerTable(ctx, mintPublicKey)

            ctx.select(
                ranked.field(VTOKEN_BALANCE_EVENT.OWNER)!!,
                ranked.field(VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW)!!,
                ranked.field(VTOKEN_BALANCE_EVENT.SIGNATURE)!!,
                ranked.field(VTOKEN_BALANCE_EVENT.SLOT)!!,
                ranked.field(VTOKEN_BALANCE_EVENT.ON_CHAIN_TIMESTAMP)!!,
                ranked.field(VTOKEN_BALANCE_EVENT.INDEXER_UPDATED_AT)!!,
            )
                .from(ranked)
                .where(ranked.field(ROW_NUMBER_ALIAS, Int::class.java)!!.eq(1))
                .and(ranked.field(VTOKEN_BALANCE_EVENT.OWNER)!!.eq(PublicKey.fromBase58Encoded(owner)))
                .fetchOne { record ->
                    VTokenOwnerFinalBalanceDto(
                        owner = record[VTOKEN_BALANCE_EVENT.OWNER]!!.toBase58(),
                        postBalanceRaw = record[VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW] ?: 0L,
                        signature = record[VTOKEN_BALANCE_EVENT.SIGNATURE]!!,
                        slot = record[VTOKEN_BALANCE_EVENT.SLOT] ?: 0L,
                        onChainTimestamp = formatDate(record[VTOKEN_BALANCE_EVENT.ON_CHAIN_TIMESTAMP]),
                        indexerUpdatedAt = formatDate(record[VTOKEN_BALANCE_EVENT.INDEXER_UPDATED_AT]),
                    )
                }
        }

    suspend fun getVTokenTotalBalance(mint: String): VTokenTotalBalanceDto = withContext(Dispatchers.IO) {
        val ctx = createContext()
        val mintPublicKey = PublicKey.fromBase58Encoded(mint)
        val ranked = latestVTokenBalancesPerOwnerTable(ctx, mintPublicKey)

        val totals = ctx.select(
            DSL.coalesce(DSL.sum(ranked.field(VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW)!!), 0L).`as`("total_balance_raw"),
            DSL.count(ranked.field(VTOKEN_BALANCE_EVENT.OWNER)!!).`as`("owners_count"),
        )
            .from(ranked)
            .where(ranked.field(ROW_NUMBER_ALIAS, Int::class.java)!!.eq(1))
            .fetchOne()

        VTokenTotalBalanceDto(
            mint = mint,
            totalBalanceRaw = totals?.get("total_balance_raw", Long::class.java) ?: 0L,
            ownersCount = totals?.get("owners_count", Long::class.java) ?: 0L,
        )
    }

    suspend fun getCuratorProposalStatesWithPagination(
        limit: Int,
        offset: Int,
        status: String?,
        proposalType: String?,
        vault: String?,
        investor: String?,
    ): Pair<Long, List<CuratorProposalStateDto>> {
        return withContext(Dispatchers.IO) {
            val ctx = createContext()
            val condition = curatorProposalCondition(
                status = status,
                proposalType = proposalType,
                vault = vault,
                investor = investor,
            )

            val total = filteredTotal(ctx, CURATOR_PROPOSAL_STATE, condition)
            val baseQuery = ctx.selectFrom(CURATOR_PROPOSAL_STATE)
            val query = if (condition == null) baseQuery else baseQuery.where(condition)

            val items = query
                .orderBy(CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT.desc(), CURATOR_PROPOSAL_STATE.ID.desc())
                .limit(limit)
                .offset(offset)
                .fetch(::toCuratorProposalStateDto)

            Pair(total, items)
        }
    }

    suspend fun getCuratorBatchSnapshotMembersWithPagination(
        batchSnapshotId: Long,
        limit: Int,
        offset: Int,
    ): Pair<Long, List<CuratorBatchSnapshotMemberDto>> {
        return withContext(Dispatchers.IO) {
            val ctx = createContext()
            val condition = CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_SNAPSHOT_ID.eq(batchSnapshotId)

            val total = filteredTotal(ctx, CURATOR_BATCH_SNAPSHOT_MEMBERS, condition)
            val items = ctx.selectFrom(CURATOR_BATCH_SNAPSHOT_MEMBERS)
                .where(condition)
                .orderBy(CURATOR_BATCH_SNAPSHOT_MEMBERS.ID.asc())
                .limit(limit)
                .offset(offset)
                .fetch { record ->
                    CuratorBatchSnapshotMemberDto(
                        id = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.ID]!!.toString(),
                        vault = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.VAULT]!!.toBase58(),
                        batchSnapshotId = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_SNAPSHOT_ID]!!,
                        batchSnapshotAccount =
                        record[CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_SNAPSHOT_ACCOUNT]!!.toBase58(),
                        proposalAccount = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ACCOUNT]!!.toBase58(),
                        proposalType = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_TYPE]!!,
                        proposalId = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.PROPOSAL_ID],
                        investor = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.INVESTOR]!!.toBase58(),
                        amountRaw = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.AMOUNT_RAW],
                        expectedAmountRaw = record[CURATOR_BATCH_SNAPSHOT_MEMBERS.EXPECTED_AMOUNT_RAW],
                        batchCreatedAt = formatDate(record[CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_CREATED_AT]),
                        batchSealedAt = formatDate(record[CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_SEALED_AT]),
                        batchFinalizedAt = formatDate(record[CURATOR_BATCH_SNAPSHOT_MEMBERS.BATCH_FINALIZED_AT]),
                        indexedAt = formatDate(record[CURATOR_BATCH_SNAPSHOT_MEMBERS.INDEXED_AT]),
                    )
                }

            Pair(total, items)
        }
    }

    suspend fun getVaultEmergencyEventsWithPagination(
        limit: Int,
        offset: Int,
        vault: String? = null,
        eventType: String? = null,
    ): Pair<Long, List<VaultEmergencyEventDto>> {
        return withContext(Dispatchers.IO) {
            val ctx = createContext()
            val conditions = mutableListOf<Condition>()

            vault?.takeIf { it.isNotBlank() }?.let {
                conditions.add(VAULT_EMERGENCY_EVENT.VAULT.eq(PublicKey.fromBase58Encoded(it)))
            }
            eventType?.takeIf { it.isNotBlank() }?.let {
                conditions.add(VAULT_EMERGENCY_EVENT.EVENT_TYPE.eq(it))
            }

            val condition = if (conditions.isNotEmpty()) DSL.and(conditions) else null

            val total = filteredTotal(ctx, VAULT_EMERGENCY_EVENT, condition)
            val baseQuery = ctx.selectFrom(VAULT_EMERGENCY_EVENT)
            val query = if (condition == null) baseQuery else baseQuery.where(condition)

            val items = query
                .orderBy(VAULT_EMERGENCY_EVENT.ID.desc())
                .limit(limit)
                .offset(offset)
                .fetch { record ->
                    VaultEmergencyEventDto(
                        id = record[VAULT_EMERGENCY_EVENT.ID]!!.toString(),
                        signature = record[VAULT_EMERGENCY_EVENT.SIGNATURE]!!,
                        slot = record[VAULT_EMERGENCY_EVENT.SLOT]!!,
                        vault = record[VAULT_EMERGENCY_EVENT.VAULT]!!.toBase58(),
                        eventType = record[VAULT_EMERGENCY_EVENT.EVENT_TYPE]!!,
                        deposits = record[VAULT_EMERGENCY_EVENT.DEPOSITS],
                        redemptions = record[VAULT_EMERGENCY_EVENT.REDEMPTIONS],
                        engagedBy = record[VAULT_EMERGENCY_EVENT.ENGAGED_BY]?.toBase58(),
                        liftedBy = record[VAULT_EMERGENCY_EVENT.LIFTED_BY]?.toBase58(),
                        onChainTimestamp = formatDate(record[VAULT_EMERGENCY_EVENT.ON_CHAIN_TIMESTAMP]),
                        indexerUpdatedAt = formatDate(record[VAULT_EMERGENCY_EVENT.INDEXER_UPDATED_AT]),
                    )
                }

            Pair(total, items)
        }
    }

    suspend fun getVaultWhitelistEventsWithPagination(
        limit: Int,
        offset: Int,
        vault: String? = null,
        owner: String? = null,
        eventType: String? = null,
    ): Pair<Long, List<VaultWhitelistEventDto>> {
        return withContext(Dispatchers.IO) {
            val ctx = createContext()
            val conditions = mutableListOf<Condition>()

            vault?.takeIf { it.isNotBlank() }?.let {
                conditions.add(VAULT_WHITELIST_EVENT.VAULT.eq(PublicKey.fromBase58Encoded(it)))
            }
            owner?.takeIf { it.isNotBlank() }?.let {
                conditions.add(VAULT_WHITELIST_EVENT.OWNER.eq(PublicKey.fromBase58Encoded(it)))
            }
            eventType?.takeIf { it.isNotBlank() }?.let {
                conditions.add(VAULT_WHITELIST_EVENT.EVENT_TYPE.eq(it))
            }

            val condition = if (conditions.isNotEmpty()) DSL.and(conditions) else null

            val total = filteredTotal(ctx, VAULT_WHITELIST_EVENT, condition)
            val baseQuery = ctx.selectFrom(VAULT_WHITELIST_EVENT)
            val query = if (condition == null) baseQuery else baseQuery.where(condition)

            val items = query
                .orderBy(VAULT_WHITELIST_EVENT.ID.desc())
                .limit(limit)
                .offset(offset)
                .fetch { record ->
                    VaultWhitelistEventDto(
                        id = record[VAULT_WHITELIST_EVENT.ID]!!.toString(),
                        signature = record[VAULT_WHITELIST_EVENT.SIGNATURE]!!,
                        slot = record[VAULT_WHITELIST_EVENT.SLOT]!!,
                        vault = record[VAULT_WHITELIST_EVENT.VAULT]!!.toBase58(),
                        owner = record[VAULT_WHITELIST_EVENT.OWNER]!!.toBase58(),
                        eventType = record[VAULT_WHITELIST_EVENT.EVENT_TYPE]!!,
                        onChainTimestamp = formatDate(record[VAULT_WHITELIST_EVENT.ON_CHAIN_TIMESTAMP]),
                        indexerUpdatedAt = formatDate(record[VAULT_WHITELIST_EVENT.INDEXER_UPDATED_AT]),
                    )
                }

            Pair(total, items)
        }
    }

    private fun curatorProposalCondition(
        status: String?,
        proposalType: String?,
        vault: String?,
        investor: String?,
    ): Condition? {
        val filters = listOfNotNull(
            status?.takeIf { it.isNotBlank() }?.let { CURATOR_PROPOSAL_STATE.STATUS.eq(it.uppercase()) },
            proposalType?.takeIf { it.isNotBlank() }?.let { CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE.eq(it.uppercase()) },
            vault?.takeIf { it.isNotBlank() }?.let { CURATOR_PROPOSAL_STATE.VAULT.eq(PublicKey.fromBase58Encoded(it)) },
            investor?.takeIf { it.isNotBlank() }?.let {
                CURATOR_PROPOSAL_STATE.INVESTOR.eq(
                    PublicKey.fromBase58Encoded(it)
                )
            },
        )
        return filters.takeIf { it.isNotEmpty() }?.let(DSL::and)
    }

    private fun latestVTokenBalancesPerOwnerTable(ctx: DSLContext, mint: PublicKey): Table<out Record> {
        val balance = VTOKEN_BALANCE_EVENT.`as`("vbe")
        val ranked = DSL.rowNumber().over(
            DSL.partitionBy(balance.OWNER)
                .orderBy(balance.SLOT.desc(), balance.ID.desc()),
        ).`as`(ROW_NUMBER_ALIAS)

        return ctx.select(
            balance.OWNER.`as`("owner"),
            balance.POST_BALANCE_RAW.`as`("post_balance_raw"),
            balance.SIGNATURE.`as`("signature"),
            balance.SLOT.`as`("slot"),
            balance.ON_CHAIN_TIMESTAMP.`as`("on_chain_timestamp"),
            balance.INDEXER_UPDATED_AT.`as`("indexer_updated_at"),
            ranked,
        )
            .from(balance)
            .where(balance.MINT.eq(mint))
            .asTable("latest_vtoken_owner_balance")
    }

    private fun toCuratorProposalStateDto(record: Record): CuratorProposalStateDto = CuratorProposalStateDto(
        id = record[CURATOR_PROPOSAL_STATE.ID]!!.toString(),
        vault = record[CURATOR_PROPOSAL_STATE.VAULT]!!.toBase58(),
        proposalType = record[CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE]!!,
        proposalAccount = record[CURATOR_PROPOSAL_STATE.PROPOSAL_ACCOUNT]!!.toBase58(),
        proposalId = record[CURATOR_PROPOSAL_STATE.PROPOSAL_ID]!!,
        investor = record[CURATOR_PROPOSAL_STATE.INVESTOR]?.toBase58(),
        status = record[CURATOR_PROPOSAL_STATE.STATUS]!!,
        batchSnapshotId = record[CURATOR_PROPOSAL_STATE.BATCH_SNAPSHOT_ID],
        batchSnapshotAccount = record[CURATOR_PROPOSAL_STATE.BATCH_SNAPSHOT_ACCOUNT]?.toBase58(),
        createdActivityId = record[CURATOR_PROPOSAL_STATE.CREATED_ACTIVITY_ID]?.toString(),
        offrampedActivityId = record[CURATOR_PROPOSAL_STATE.OFFRAMPED_ACTIVITY_ID]?.toString(),
        settledActivityId = record[CURATOR_PROPOSAL_STATE.SETTLED_ACTIVITY_ID]?.toString(),
        cancelledActivityId = record[CURATOR_PROPOSAL_STATE.CANCELLED_ACTIVITY_ID]?.toString(),
        createdSignature = record[CURATOR_PROPOSAL_STATE.CREATED_SIGNATURE],
        offrampedSignature = record[CURATOR_PROPOSAL_STATE.OFFRAMPED_SIGNATURE],
        settledSignature = record[CURATOR_PROPOSAL_STATE.SETTLED_SIGNATURE],
        cancelledSignature = record[CURATOR_PROPOSAL_STATE.CANCELLED_SIGNATURE],
        usdcTxSignature = record[CURATOR_PROPOSAL_STATE.USDC_TX_SIGNATURE],
        depositUsdcAmountRaw = record[CURATOR_PROPOSAL_STATE.DEPOSIT_USDC_AMOUNT_RAW],
        redemptionVtokenAmountRaw = record[CURATOR_PROPOSAL_STATE.REDEMPTION_VTOKEN_AMOUNT_RAW],
        redemptionExpectedUsdcRaw = record[CURATOR_PROPOSAL_STATE.REDEMPTION_EXPECTED_USDC_RAW],
        offrampedUsdcRaw = record[CURATOR_PROPOSAL_STATE.OFFRAMPED_USDC_RAW],
        settledUsdcRaw = record[CURATOR_PROPOSAL_STATE.SETTLED_USDC_RAW],
        settledVtokensMintedRaw = record[CURATOR_PROPOSAL_STATE.SETTLED_VTOKENS_MINTED_RAW],
        settlementFeeProfitRaw = record[CURATOR_PROPOSAL_STATE.SETTLEMENT_FEE_PROFIT_RAW],
        settledVtokensBurnedRaw = record[CURATOR_PROPOSAL_STATE.SETTLED_VTOKENS_BURNED_RAW],
        settledUsdcPaidRaw = record[CURATOR_PROPOSAL_STATE.SETTLED_USDC_PAID_RAW],
        settledVtokenPriceRaw = record[CURATOR_PROPOSAL_STATE.SETTLED_VTOKEN_PRICE_RAW],
        redemptionExitFeeRaw = record[CURATOR_PROPOSAL_STATE.REDEMPTION_EXIT_FEE_RAW],
        nettedUsdcRaw = record[CURATOR_PROPOSAL_STATE.NETTED_USDC_RAW] ?: 0L,
        matchedUsdcRaw = record[CURATOR_PROPOSAL_STATE.MATCHED_USDC_RAW] ?: 0L,
        onChainCreatedTimestamp = formatDate(record[CURATOR_PROPOSAL_STATE.ON_CHAIN_CREATED_TIMESTAMP]),
        onChainOfframpedTimestamp = formatDate(record[CURATOR_PROPOSAL_STATE.ON_CHAIN_OFFRAMPED_TIMESTAMP]),
        onChainSettlementTimestamp = formatDate(record[CURATOR_PROPOSAL_STATE.ON_CHAIN_SETTLEMENT_TIMESTAMP]),
        onChainCancelledTimestamp = formatDate(record[CURATOR_PROPOSAL_STATE.ON_CHAIN_CANCELLED_TIMESTAMP]),
        snapshotSealedTimestamp = formatDate(record[CURATOR_PROPOSAL_STATE.SNAPSHOT_SEALED_TIMESTAMP]),
        snapshotFinalizedTimestamp = formatDate(record[CURATOR_PROPOSAL_STATE.SNAPSHOT_FINALIZED_TIMESTAMP]),
        indexerCreatedAt = formatDate(record[CURATOR_PROPOSAL_STATE.INDEXER_CREATED_AT]),
        indexerOfframpedAt = formatDate(record[CURATOR_PROPOSAL_STATE.INDEXER_OFFRAMPED_AT]),
        indexerSettledAt = formatDate(record[CURATOR_PROPOSAL_STATE.INDEXER_SETTLED_AT]),
        indexerCancelledAt = formatDate(record[CURATOR_PROPOSAL_STATE.INDEXER_CANCELLED_AT]),
        indexerUpdatedAt = formatDate(record[CURATOR_PROPOSAL_STATE.INDEXER_UPDATED_AT]),
    )
}

/** Combines the conditions that are present; null when none are, meaning no WHERE clause. */
private fun allOf(vararg conditions: Condition?): Condition? =
    conditions.filterNotNull().takeIf { it.isNotEmpty() }?.let(DSL::and)

private fun settledCondition(includeSettled: Boolean?, settledActivityIdField: Field<Long?>): Condition? =
    when (includeSettled) {
        true -> settledActivityIdField.isNotNull
        false -> settledActivityIdField.isNull
        null -> null
    }

/** A blank investor means no filter, matching how the curator proposal filters behave. */
private fun depositCondition(includeSettled: Boolean?, investor: String?): Condition? = allOf(
    settledCondition(includeSettled, DEPOSIT_EVENT.SETTLED_ACTIVITY_ID),
    investor?.takeIf { it.isNotBlank() }?.let {
        DEPOSIT_EVENT.INVESTOR.eq(PublicKey.fromBase58Encoded(it))
    },
)

private fun redemptionCondition(includeSettled: Boolean?, investor: String?): Condition? = allOf(
    settledCondition(includeSettled, REDEMPTION_EVENT.SETTLED_ACTIVITY_ID),
    investor?.takeIf { it.isNotBlank() }?.let {
        REDEMPTION_EVENT.INVESTOR.eq(PublicKey.fromBase58Encoded(it))
    },
)

private const val ROW_NUMBER_ALIAS = "rn"

enum class VTokenBalanceOrderBy {
    ID, // default, order by id
    BALANCE_ASC, // smallest balance first
    BALANCE_DESC, // largest balance first
    UPDATED_ASC, // oldest update first
    UPDATED_DESC, // newest update first
}
