package com.r3.protocol.indexer.projector.pnl

import com.r3.protocol.indexer.derive.handlers.price.DailyNav
import com.r3.protocol.indexer.jooq.tables.references.CURATOR_PROPOSAL_STATE
import com.r3.protocol.indexer.jooq.tables.references.DEPOSIT_EVENT
import com.r3.protocol.indexer.jooq.tables.references.INVESTOR_PNL_DAILY_SNAPSHOT
import com.r3.protocol.indexer.jooq.tables.references.NETTING_DEPOSIT_AGGREGATE
import com.r3.protocol.indexer.jooq.tables.references.NETTING_EVENT
import com.r3.protocol.indexer.jooq.tables.references.RAW_TRANSACTION
import com.r3.protocol.indexer.jooq.tables.references.REDEMPTION_EVENT
import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_BALANCE_EVENT
import com.r3.protocol.indexer.jooq.tables.references.VTOKEN_PRICE_EVENT
import com.r3.protocol.indexer.projector.core.ProjectorSourceCursorStore
import com.r3.protocol.indexer.projector.core.ProjectorSourceCursorStore.Watermark
import com.r3.protocol.indexer.projector.core.TrackedSource
import org.jooq.Condition
import org.jooq.DSLContext
import org.jooq.Field
import org.jooq.Query
import org.jooq.SQLDialect
import org.jooq.Select
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneOffset
import javax.sql.DataSource

/**
 * Computes a daily per-investor PnL series: one [investor_pnl_daily_snapshot] row per (investor,
 * mint, NAV date). A "NAV date" is any calendar date (UTC) that has at least one
 * [vtoken_price_event] for the mint — the vault prices its vToken once a day, so this table
 * naturally has no weekend rows without any day-of-week logic here.
 *
 * The vToken is priced once a day, so unlike a continuously-traded position there is no need for
 * time-weighting (Modified Dietz / TWR): PnL over any window is simply
 *
 *   pnl_usdc = (endValue - startValue) + redemptionsSettledInWindow - depositsSettledInWindow
 *
 * Each row stores the running totals (value, cumulative deposits settled, cumulative redemptions
 * settled) as of that date's NAV strike, so windowed PnL between any two dates — which
 * [com.r3.protocol.indexer.query.QueryRepository] computes — is a plain subtraction of two rows,
 * no re-scanning of cash flows at read time.
 *
 * "Settled" here includes netting-matched flows folded in at netting time, not deferred to formal
 * settlement — a redemption whose vTokens were transferred out via netting drops the investor's
 * balance (and therefore value) at that moment, and the matching netting_event cash flow is
 * recognized at the same moment, so the two always net out correctly even when formal settlement
 * (or never) happens later.
 *
 * A pending redemption's vTokens sit in the vault's escrow, not the investor's account, until it
 * settles; they still count towards the investor's balance (and value) until then — see
 * [loadRedemptionEscrowTimelines].
 *
 * Incremental: a row for date D depends only on events at or before D's NAV time, so a recompute
 * rebuilds only the dates from the earliest changed event onwards (see [trackedSources]) and
 * leaves earlier rows alone. The open day, the latest NAV date, is rebuilt on every price or
 * balance event landing on it, and stops being touched once the next day is priced. Reads are
 * bounded the same way: state as of the last NAV time before the rebuilt dates (`prevTs`) is
 * read as one aggregate per investor, only events after it in detail. With no cursor or a new
 * [PROJECTION_VERSION] the whole history is rebuilt.
 */
class InvestorPnlDbStore(
    private val dataSource: DataSource,
) : InvestorPnlStore {

    private val cursorStore = ProjectorSourceCursorStore(dataSource)

    private data class NavPoint(val ts: OffsetDateTime, val priceRaw: Long)
    private data class Flow(val ts: OffsetDateTime, val amount: Long)

    /** Sorted (ts, cumulativeBalanceAfterThisEvent) pairs for one owner. */
    private class BalanceTimeline(val points: List<Pair<OffsetDateTime, Long>>) {
        fun balanceAsOf(ts: OffsetDateTime): Long {
            var lo = 0
            var hi = points.size - 1
            var result = -1
            while (lo <= hi) {
                val mid = (lo + hi) / 2
                if (!points[mid].first.isAfter(ts)) {
                    result = mid
                    lo = mid + 1
                } else {
                    hi = mid - 1
                }
            }
            return if (result >= 0) points[result].second else 0L
        }
    }

    private data class DailyRow(
        val investor: String,
        val date: LocalDate,
        val balanceRaw: Long,
        val priceRaw: Long,
        val valueUsdcRaw: Long,
        val cumulativeDepositsUsdcRaw: Long,
        val cumulativeRedemptionsUsdcRaw: Long,
    )

    override fun hasNewWork(processorName: String, vault: String, mint: String): Boolean =
        cursorStore.hasNewWork(processorName, trackedSources(vault, mint), PROJECTION_VERSION)

    /**
     * What this projection is derived from, split by how each source is scoped: prices and
     * balances belong to the mint, cash flows belong to the vault. Every source is filtered, so
     * another vault's activity neither triggers a recompute here nor reaches the output.
     *
     * Each source's `earliestChange` is the earliest on-chain time among its changed rows that
     * the projection reads, by the same clock the rows are valued with; the rebuild starts at
     * that time's UTC date. `netting_deposit_aggregate` (the netted part of a deposit) is not
     * tracked: it is written alongside the [NETTING_EVENT] it sums, which is.
     */
    private fun trackedSources(vault: String, mint: String): List<TrackedSource> =
        mintSources(PublicKey.fromBase58Encoded(mint)) + vaultSources(PublicKey.fromBase58Encoded(vault))

    private fun mintSources(mintKey: PublicKey): List<TrackedSource> = listOf(
        TrackedSource(
            name = VTOKEN_PRICE_EVENT.name,
            maxId = DSL.field(
                DSL.select(DSL.coalesce(DSL.max(VTOKEN_PRICE_EVENT.ID), 0L))
                    .from(VTOKEN_PRICE_EVENT)
                    .where(VTOKEN_PRICE_EVENT.MINT.eq(mintKey)),
            ),
            // VTokenPriceEventDbStore moves a day's row forward in place for a repeated price.
            maxUpdatedAt = DSL.field(
                DSL.select(DSL.max(VTOKEN_PRICE_EVENT.INDEXER_UPDATED_AT))
                    .from(VTOKEN_PRICE_EVENT)
                    .where(VTOKEN_PRICE_EVENT.MINT.eq(mintKey)),
            ),
            // A moved row keeps its on-chain day but its block time can cross midnight, so the
            // earlier of the two dates the day it was moved from.
            earliestChange = { since ->
                DSL.field(
                    DSL.select(DSL.min(DSL.least(DailyNav.NAV_TS, VTOKEN_PRICE_EVENT.ON_CHAIN_TIMESTAMP)))
                        .from(VTOKEN_PRICE_EVENT)
                        .leftJoin(RAW_TRANSACTION)
                        .on(RAW_TRANSACTION.SIGNATURE.eq(VTOKEN_PRICE_EVENT.SIGNATURE))
                        .where(VTOKEN_PRICE_EVENT.MINT.eq(mintKey))
                        .and(
                            VTOKEN_PRICE_EVENT.ID.gt(since.id)
                                .or(updatedAfter(VTOKEN_PRICE_EVENT.INDEXER_UPDATED_AT, since)),
                        ),
                )
            },
        ),
        TrackedSource(
            name = VTOKEN_BALANCE_EVENT.name,
            maxId = DSL.field(
                DSL.select(DSL.coalesce(DSL.max(VTOKEN_BALANCE_EVENT.ID), 0L))
                    .from(VTOKEN_BALANCE_EVENT)
                    .where(VTOKEN_BALANCE_EVENT.MINT.eq(mintKey)),
            ),
            earliestChange = { since ->
                DSL.field(
                    DSL.select(DSL.min(RAW_TRANSACTION.BLOCK_TIME))
                        .from(VTOKEN_BALANCE_EVENT)
                        .join(RAW_TRANSACTION)
                        .on(RAW_TRANSACTION.SIGNATURE.eq(VTOKEN_BALANCE_EVENT.SIGNATURE))
                        .where(VTOKEN_BALANCE_EVENT.MINT.eq(mintKey))
                        .and(VTOKEN_BALANCE_EVENT.ID.gt(since.id)),
                )
            },
        ),
    )

    /**
     * Deposits and redemptions are edited in place after insert — settled, rejected, cancelled —
     * so a new max id is not enough to notice them; each also tracks the latest of its own
     * timestamps.
     */
    private fun vaultSources(vaultKey: PublicKey): List<TrackedSource> = listOf(
        TrackedSource(
            name = DEPOSIT_EVENT.name,
            maxId = DSL.field(
                DSL.select(DSL.coalesce(DSL.max(DEPOSIT_EVENT.ID), 0L))
                    .from(DEPOSIT_EVENT)
                    .where(DEPOSIT_EVENT.VAULT.eq(vaultKey)),
            ),
            maxUpdatedAt = DSL.field(
                DSL.select(
                    DSL.max(
                        DSL.greatest(
                            DEPOSIT_EVENT.INDEXER_DEPOSIT_TIMESTAMP,
                            DEPOSIT_EVENT.INDEXER_SETTLEMENT_TIMESTAMP,
                            DEPOSIT_EVENT.INDEXER_DEPOSIT_REJECTION_TIMESTAMP,
                            DEPOSIT_EVENT.INDEXER_BATCH_SNAPSHOT_TIMESTAMP,
                        ),
                    ),
                ).from(DEPOSIT_EVENT).where(DEPOSIT_EVENT.VAULT.eq(vaultKey)),
            ),
            earliestChange = { since -> depositEarliestChange(vaultKey, since) },
        ),
        TrackedSource(
            name = REDEMPTION_EVENT.name,
            maxId = DSL.field(
                DSL.select(DSL.coalesce(DSL.max(REDEMPTION_EVENT.ID), 0L))
                    .from(REDEMPTION_EVENT)
                    .where(REDEMPTION_EVENT.VAULT.eq(vaultKey)),
            ),
            maxUpdatedAt = DSL.field(
                DSL.select(
                    DSL.max(
                        DSL.greatest(
                            REDEMPTION_EVENT.INDEXER_CREATED_TIMESTAMP,
                            REDEMPTION_EVENT.INDEXER_SETTLED_TIMESTAMP,
                            REDEMPTION_EVENT.INDEXER_CANCELLED_TIMESTAMP,
                        ),
                    ),
                ).from(REDEMPTION_EVENT).where(REDEMPTION_EVENT.VAULT.eq(vaultKey)),
            ),
            earliestChange = { since -> redemptionEarliestChange(vaultKey, since) },
        ),
        TrackedSource(
            name = NETTING_EVENT.name,
            maxId = DSL.field(
                DSL.select(DSL.coalesce(DSL.max(NETTING_EVENT.ID), 0L))
                    .from(NETTING_EVENT)
                    .where(NETTING_EVENT.VAULT.eq(vaultKey)),
            ),
            earliestChange = { since -> nettingEarliestChange(vaultKey, since) },
        ),
    )

    /**
     * A deposit reaches the snapshots only through its settled USDC, counted in cumulative deposits
     * from the settlement time; its creation, rejection or batching changes no snapshot. (The vTokens
     * it mints come in through the balance events.)
     */
    private fun depositEarliestChange(vaultKey: PublicKey, since: Watermark): Field<OffsetDateTime?> = DSL.field(
        DSL.select(DSL.min(DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP))
            .from(DEPOSIT_EVENT)
            .where(DEPOSIT_EVENT.VAULT.eq(vaultKey))
            .and(updatedAfter(DEPOSIT_EVENT.INDEXER_SETTLEMENT_TIMESTAMP, since)),
    )

    /** Creation locks escrow, settlement pays out and releases it, cancellation releases it. */
    private fun redemptionEarliestChange(vaultKey: PublicKey, since: Watermark): Field<OffsetDateTime?> = DSL.field(
        DSL.select(
            DSL.min(
                DSL.least(
                    changedAt(
                        REDEMPTION_EVENT.ON_CHAIN_CREATED_TIMESTAMP,
                        REDEMPTION_EVENT.INDEXER_CREATED_TIMESTAMP,
                        since,
                    ),
                    changedAt(
                        REDEMPTION_EVENT.ON_CHAIN_SETTLED_TIMESTAMP,
                        REDEMPTION_EVENT.INDEXER_SETTLED_TIMESTAMP,
                        since,
                    ),
                    changedAt(
                        REDEMPTION_EVENT.ON_CHAIN_CANCELLED_TIMESTAMP,
                        REDEMPTION_EVENT.INDEXER_CANCELLED_TIMESTAMP,
                        since,
                    ),
                ),
            ),
        ).from(REDEMPTION_EVENT).where(REDEMPTION_EVENT.VAULT.eq(vaultKey)),
    )

    private fun nettingEarliestChange(vaultKey: PublicKey, since: Watermark): Field<OffsetDateTime?> = DSL.field(
        DSL.select(DSL.min(NETTING_EVENT.ON_CHAIN_TIMESTAMP))
            .from(NETTING_EVENT)
            .where(NETTING_EVENT.VAULT.eq(vaultKey))
            .and(NETTING_EVENT.ID.gt(since.id)),
    )

    /** A row's indexer timestamp moved past the cursor; with no recorded timestamp, every row did. */
    private fun updatedAfter(indexerTs: Field<OffsetDateTime?>, since: Watermark): Condition =
        since.updatedAt?.let { indexerTs.gt(it) } ?: indexerTs.isNotNull

    /** [onChainTs] if the step it times was indexed after the cursor, else NULL (ignored by LEAST/MIN). */
    private fun changedAt(onChainTs: Field<OffsetDateTime?>, indexerTs: Field<OffsetDateTime?>, since: Watermark) =
        DSL.`when`(updatedAfter(indexerTs, since), onChainTs)

    override fun recomputeForMint(processorName: String, vault: String, mint: String) {
        val mintKey = PublicKey.fromBase58Encoded(mint)
        val vaultKey = PublicKey.fromBase58Encoded(vault)
        val sources = trackedSources(vault, mint)
        val dsl = DSL.using(dataSource, SQLDialect.POSTGRES)
        dsl.transaction { config ->
            val tx = DSL.using(config)
            // Capture watermarks BEFORE reading so we never advance past data we did not read.
            val positions = cursorStore.currentPositions(tx, sources)

            // null: rebuild the whole history.
            val fromDate = when (val change = cursorStore.changeSince(tx, processorName, sources, PROJECTION_VERSION)) {
                ProjectorSourceCursorStore.Change.Full -> null

                is ProjectorSourceCursorStore.Change.Since -> change.from.utcDate()

                ProjectorSourceCursorStore.Change.None -> {
                    cursorStore.advance(tx, processorName, positions)
                    return@transaction
                }
            }
            // Everything at or before this is already reflected in the rows kept before fromDate.
            val prevTs = fromDate?.let { DailyNav.latestTsBefore(tx, mintKey, it) }

            val navPoints = loadNavByDate(tx, mintKey, fromDate)
            val vaultAddresses = DSL.select(DEPOSIT_EVENT.VAULT).from(DEPOSIT_EVENT)
                .union(DSL.select(REDEMPTION_EVENT.VAULT).from(REDEMPTION_EVENT))
                .union(DSL.select(CURATOR_PROPOSAL_STATE.VAULT).from(CURATOR_PROPOSAL_STATE))

            val investors = tx.selectDistinct(VTOKEN_BALANCE_EVENT.OWNER)
                .from(VTOKEN_BALANCE_EVENT)
                .where(VTOKEN_BALANCE_EVENT.MINT.eq(mintKey))
                .and(VTOKEN_BALANCE_EVENT.OWNER.notIn(vaultAddresses))
                .fetch()
                .map { it[VTOKEN_BALANCE_EVENT.OWNER]!!.toBase58() }

            val rows = if (navPoints.isEmpty() || investors.isEmpty()) {
                emptyList()
            } else {
                buildDailyRows(tx, vaultKey, mintKey, navPoints, investors, prevTs)
            }

            rewriteSnapshots(tx, mintKey, fromDate, rows)
            cursorStore.advance(tx, processorName, positions)
            cursorStore.writeVersion(tx, processorName, PROJECTION_VERSION)
        }
    }

    private fun buildDailyRows(
        tx: DSLContext,
        vaultKey: PublicKey,
        mintKey: PublicKey,
        navPoints: List<NavPoint>,
        investors: List<String>,
        prevTs: OffsetDateTime?,
    ): List<DailyRow> {
        val balances = loadBalanceTimelines(tx, mintKey, prevTs)
        val escrowed = loadRedemptionEscrowTimelines(tx, vaultKey, prevTs)
        val depositFlows = loadDepositFlows(tx, vaultKey, prevTs)
        val redemptionFlows = loadRedemptionFlows(tx, vaultKey, prevTs)
        val boundaries = navPoints.map { it.ts }

        val rows = ArrayList<DailyRow>()
        investors.forEach { investor ->
            val balanceTimeline = balances[investor] ?: BalanceTimeline(emptyList())
            val activeStart = balanceTimeline.points.firstOrNull()?.first ?: return@forEach

            val cumulativeDeposits = cumulativeAsOfBoundaries(depositFlows[investor] ?: emptyList(), boundaries)
            val cumulativeRedemptions = cumulativeAsOfBoundaries(redemptionFlows[investor] ?: emptyList(), boundaries)

            val escrowTimeline = escrowed[investor]

            navPoints.forEachIndexed { i, nav ->
                if (nav.ts.isBefore(activeStart)) return@forEachIndexed
                val balance = balanceTimeline.balanceAsOf(nav.ts) + (escrowTimeline?.balanceAsOf(nav.ts) ?: 0L)
                rows += DailyRow(
                    investor = investor,
                    date = nav.ts.utcDate(),
                    balanceRaw = balance,
                    priceRaw = nav.priceRaw,
                    valueUsdcRaw = valueUsdc(balance, nav.priceRaw),
                    cumulativeDepositsUsdcRaw = cumulativeDeposits[i],
                    cumulativeRedemptionsUsdcRaw = cumulativeRedemptions[i],
                )
            }
        }
        return rows
    }

    /** The vToken's NAV per UTC day, ascending: see [DailyNav.load] for how a day's price is chosen. */
    private fun loadNavByDate(tx: DSLContext, mintKey: PublicKey, from: LocalDate?): List<NavPoint> =
        DailyNav.load(tx, mintKey, from).map { NavPoint(it.ts, it.priceRaw) }

    /**
     * Per-owner vToken balance after each event, ordered by time.
     *
     * The time comes from the transaction the event was decoded out of, not from
     * `vtoken_balance_event.on_chain_timestamp`: that column is written from
     * `VTokenBalanceChangeDecoder`'s `blockTime`, which is hardcoded null, so it is NULL for
     * every row and nothing ever backfills it. Filtering on it dropped every event and left
     * this projector writing no snapshots at all. `raw_transaction.block_time` is populated
     * by ingestion and is the same instant.
     *
     * The balance is `post_balance_raw` — the account's balance after the transaction, taken
     * straight from Solana's token metadata — rather than a running sum of `delta_raw`. A sum
     * is only correct if every event since the mint's genesis is present, so one missing row
     * would offset every later balance for that owner permanently; each post-balance is
     * self-correcting. It also means the history up to [prevTs] collapses to each owner's last
     * event at or before it.
     */
    private fun loadBalanceTimelines(
        tx: DSLContext,
        mintKey: PublicKey,
        prevTs: OffsetDateTime?,
    ): Map<String, BalanceTimeline> {
        val points = mutableMapOf<String, MutableList<Pair<OffsetDateTime, Long>>>()
        val fields = listOf(
            VTOKEN_BALANCE_EVENT.OWNER,
            RAW_TRANSACTION.BLOCK_TIME,
            VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW,
        )
        val seed = prevTs?.let {
            tx.selectDistinct(fields)
                .on(VTOKEN_BALANCE_EVENT.OWNER)
                .from(VTOKEN_BALANCE_EVENT)
                .join(RAW_TRANSACTION)
                .on(RAW_TRANSACTION.SIGNATURE.eq(VTOKEN_BALANCE_EVENT.SIGNATURE))
                .where(VTOKEN_BALANCE_EVENT.MINT.eq(mintKey))
                .and(RAW_TRANSACTION.BLOCK_TIME.le(prevTs))
                .orderBy(VTOKEN_BALANCE_EVENT.OWNER, RAW_TRANSACTION.BLOCK_TIME.desc(), VTOKEN_BALANCE_EVENT.ID.desc())
                .fetch()
        }.orEmpty()
        val tail = tx.select(fields)
            .from(VTOKEN_BALANCE_EVENT)
            .join(RAW_TRANSACTION)
            .on(RAW_TRANSACTION.SIGNATURE.eq(VTOKEN_BALANCE_EVENT.SIGNATURE))
            .where(VTOKEN_BALANCE_EVENT.MINT.eq(mintKey))
            .and(prevTs?.let { RAW_TRANSACTION.BLOCK_TIME.gt(it) } ?: RAW_TRANSACTION.BLOCK_TIME.isNotNull)
            .orderBy(VTOKEN_BALANCE_EVENT.OWNER, RAW_TRANSACTION.BLOCK_TIME, VTOKEN_BALANCE_EVENT.ID)
            .fetch()
        (seed + tail)
            .forEach { row ->
                val owner = row[VTOKEN_BALANCE_EVENT.OWNER]!!.toBase58()
                val ts = row[RAW_TRANSACTION.BLOCK_TIME]!!
                points.getOrPut(owner) { mutableListOf() }.add(ts to row[VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW]!!)
            }
        return points.mapValues { (_, list) -> BalanceTimeline(list) }
    }

    /**
     * Per-redeemer vTokens locked in the vault's escrow by a pending redemption, ordered by time.
     *
     * `create_redemption_proposal` moves the redeemed vTokens out of the investor's own account
     * (which is all [loadBalanceTimelines] sees) into escrow, but the USDC for them is only
     * recognized at settlement. Without adding the escrowed amount back, the investor's value
     * drops by the whole redemption the moment it is requested and PnL reads that as a loss until
     * settlement pays it back. The claim is still theirs while pending, priced at each day's NAV
     * like the rest of their position.
     *
     * Each redemption locks its full amount at creation, then leaves escrow in slices: whatever
     * netting offsets (paid out as a [NETTING_EVENT] cash flow at the same moment), and the
     * remainder at settlement (paid out then) or cancellation (returned to the investor's account,
     * which the balance timeline picks up at the same moment). A fully offset redemption is never
     * settled or cancelled — its netting slices alone bring it to zero.
     *
     * A redemption released at or before [prevTs] nets to zero from then on, so only those still
     * open at [prevTs] (and their nettings) are read.
     */
    private fun loadRedemptionEscrowTimelines(
        tx: DSLContext,
        vaultKey: PublicKey,
        prevTs: OffsetDateTime?,
    ): Map<String, BalanceTimeline> {
        val releasedTs = DSL.coalesce(
            REDEMPTION_EVENT.ON_CHAIN_SETTLED_TIMESTAMP,
            REDEMPTION_EVENT.ON_CHAIN_CANCELLED_TIMESTAMP,
        )
        val openAtPrev = prevTs?.let { releasedTs.isNull.or(releasedTs.gt(it)) }
        val netted = loadNettedSlices(tx, vaultKey, openAtPrev)

        val deltas = mutableMapOf<String, MutableList<Pair<OffsetDateTime, Long>>>()
        tx.select(
            REDEMPTION_EVENT.INVESTOR,
            REDEMPTION_EVENT.PROPOSAL_ID,
            REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW,
            REDEMPTION_EVENT.ON_CHAIN_CREATED_TIMESTAMP,
            releasedTs.`as`("released_ts"),
        )
            .from(REDEMPTION_EVENT)
            .where(REDEMPTION_EVENT.VAULT.eq(vaultKey))
            .and(openAtPrev ?: DSL.noCondition())
            .fetch()
            .forEach { row ->
                val investor = row[REDEMPTION_EVENT.INVESTOR]!!.toBase58()
                val locked = row[REDEMPTION_EVENT.VTOKEN_AMOUNT_RAW]!!
                val releasedAt = row.get("released_ts", OffsetDateTime::class.java)
                val investorDeltas = deltas.getOrPut(investor) { mutableListOf() }
                investorDeltas += row[REDEMPTION_EVENT.ON_CHAIN_CREATED_TIMESTAMP]!! to locked

                var remaining = locked
                netted[investor to row[REDEMPTION_EVENT.PROPOSAL_ID]!!].orEmpty()
                    .filter { (ts, _) -> releasedAt == null || !ts.isAfter(releasedAt) }
                    .sortedBy { it.first }
                    .forEach { (ts, amount) ->
                        val slice = minOf(amount, remaining)
                        investorDeltas += ts to -slice
                        remaining -= slice
                    }
                if (releasedAt != null && remaining > 0) investorDeltas += releasedAt to -remaining
            }

        return deltas.mapValues { (_, list) ->
            var running = 0L
            BalanceTimeline(
                list.sortedBy { it.first }.map { (ts, delta) ->
                    running += delta
                    ts to running
                },
            )
        }
    }

    /**
     * vTokens each (redeemer, redemption proposal) had netted, by time; with [openRedemptions],
     * only for the redemptions it matches.
     */
    private fun loadNettedSlices(
        tx: DSLContext,
        vaultKey: PublicKey,
        openRedemptions: Condition?,
    ): Map<Pair<String, Long>, List<Pair<OffsetDateTime, Long>>> {
        val netted = mutableMapOf<Pair<String, Long>, MutableList<Pair<OffsetDateTime, Long>>>()
        tx.select(
            NETTING_EVENT.REDEEMER,
            NETTING_EVENT.REDEMPTION_PROPOSAL_ID,
            NETTING_EVENT.ON_CHAIN_TIMESTAMP,
            NETTING_EVENT.VTOKEN_AMOUNT_RAW,
        )
            .from(NETTING_EVENT)
            .where(NETTING_EVENT.VAULT.eq(vaultKey))
            .and(
                openRedemptions?.let {
                    NETTING_EVENT.REDEMPTION_PROPOSAL_ID.`in`(
                        DSL.select(REDEMPTION_EVENT.PROPOSAL_ID)
                            .from(REDEMPTION_EVENT)
                            .where(REDEMPTION_EVENT.VAULT.eq(vaultKey))
                            .and(it),
                    )
                } ?: DSL.noCondition(),
            )
            .fetch()
            .forEach { row ->
                val key = row[NETTING_EVENT.REDEEMER]!!.toBase58() to row[NETTING_EVENT.REDEMPTION_PROPOSAL_ID]!!
                netted.getOrPut(key) { mutableListOf() }
                    .add(row[NETTING_EVENT.ON_CHAIN_TIMESTAMP]!! to row[NETTING_EVENT.VTOKEN_AMOUNT_RAW]!!)
            }
        return netted
    }

    /**
     * Deposit cash inflows, per investor, across all time: immediate netting transfers plus the
     * non-netted residual minted at final settlement. Not window-filtered — callers slice the
     * per-investor list against whatever boundaries they need.
     *
     * Scoped to one vault. These tables hold every vault's flows, and an investor in two vaults
     * would otherwise have both vaults' deposits subtracted from each vault's PnL — reporting a
     * loss the size of the other vault's deposit.
     */
    private fun loadDepositFlows(
        tx: DSLContext,
        vaultKey: PublicKey,
        prevTs: OffsetDateTime?,
    ): Map<String, List<Flow>> {
        val residual = DSL.greatest(
            DEPOSIT_EVENT.USDC_AMOUNT_RAW.minus(DSL.coalesce(NETTING_DEPOSIT_AGGREGATE.NETTED_USDC_RAW, 0L)),
            DSL.inline(0L),
        )
        val nettingBranch = tx.select(
            NETTING_EVENT.DEPOSITOR.`as`("investor"),
            NETTING_EVENT.USDC_AMOUNT_RAW.`as`("amount"),
            NETTING_EVENT.ON_CHAIN_TIMESTAMP.`as`("flow_ts"),
        ).from(NETTING_EVENT).where(NETTING_EVENT.VAULT.eq(vaultKey))
        val settlementBranch = tx.select(
            DEPOSIT_EVENT.INVESTOR.`as`("investor"),
            residual.`as`("amount"),
            DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP.`as`("flow_ts"),
        )
            .from(DEPOSIT_EVENT)
            .leftJoin(NETTING_DEPOSIT_AGGREGATE)
            .on(NETTING_DEPOSIT_AGGREGATE.VAULT.eq(DEPOSIT_EVENT.VAULT))
            .and(NETTING_DEPOSIT_AGGREGATE.DEPOSITOR.eq(DEPOSIT_EVENT.INVESTOR))
            .and(NETTING_DEPOSIT_AGGREGATE.DEPOSIT_PROPOSAL_ID.eq(DEPOSIT_EVENT.PROPOSAL_ID))
            .where(DEPOSIT_EVENT.VAULT.eq(vaultKey))
            .and(DEPOSIT_EVENT.ON_CHAIN_SETTLEMENT_TIMESTAMP.isNotNull)
            .and(residual.gt(0L))

        return loadFlows(tx, nettingBranch.unionAll(settlementBranch), prevTs)
    }

    /**
     * Redemption cash outflows, per investor, across all time: formal settlement residual plus
     * immediate netting payouts. Not window-filtered, see [loadDepositFlows].
     */
    private fun loadRedemptionFlows(
        tx: DSLContext,
        vaultKey: PublicKey,
        prevTs: OffsetDateTime?,
    ): Map<String, List<Flow>> {
        val settledBranch = tx.select(
            REDEMPTION_EVENT.INVESTOR.`as`("investor"),
            REDEMPTION_EVENT.SETTLED_USDC_PAID_RAW.`as`("amount"),
            REDEMPTION_EVENT.ON_CHAIN_SETTLED_TIMESTAMP.`as`("flow_ts"),
        )
            .from(REDEMPTION_EVENT)
            .where(REDEMPTION_EVENT.VAULT.eq(vaultKey))
            .and(REDEMPTION_EVENT.SETTLED_USDC_PAID_RAW.isNotNull)
        val nettingBranch = tx.select(
            NETTING_EVENT.REDEEMER.`as`("investor"),
            NETTING_EVENT.USDC_AMOUNT_RAW.`as`("amount"),
            NETTING_EVENT.ON_CHAIN_TIMESTAMP.`as`("flow_ts"),
        ).from(NETTING_EVENT).where(NETTING_EVENT.VAULT.eq(vaultKey))

        return loadFlows(tx, settledBranch.unionAll(nettingBranch), prevTs)
    }

    /**
     * [flows] (investor, amount, flow_ts) per investor. With [prevTs], the flows at or before it
     * come back summed into one flow at [prevTs]: every boundary after it counts them in full.
     */
    private fun loadFlows(tx: DSLContext, flows: Select<*>, prevTs: OffsetDateTime?): Map<String, List<Flow>> {
        val t = flows.asTable("flows")
        val investor = t.field("investor")!!
        val amount = t.field("amount", Long::class.java)!!
        val flowTs = t.field("flow_ts", OffsetDateTime::class.java)!!
        val tail = tx.select(investor, amount, flowTs).from(t)
            .where(prevTs?.let { flowTs.gt(it) } ?: DSL.noCondition())
            .fetch()
        val seed = prevTs?.let {
            tx.select(investor, DSL.sum(amount).`as`("amount"), DSL.value(it).`as`("flow_ts"))
                .from(t)
                .where(flowTs.le(it))
                .groupBy(investor)
                .fetch()
        }.orEmpty()
        return (seed + tail)
            .mapNotNull { row -> toInvestorFlow(row) }
            .groupBy({ it.first }, { it.second })
    }

    private fun toInvestorFlow(row: org.jooq.Record): Pair<String, Flow>? {
        val investor = row.get("investor", PublicKey::class.java)?.toBase58() ?: return null
        val ts = row.get("flow_ts", OffsetDateTime::class.java) ?: return null
        val amount = row.get("amount", Long::class.java) ?: 0L
        return investor to Flow(ts, amount)
    }

    /** Cumulative flow total as of each of [boundaries] (ascending), one output per boundary. */
    private fun cumulativeAsOfBoundaries(flows: List<Flow>, boundaries: List<OffsetDateTime>): LongArray {
        val sorted = flows.sortedBy { it.ts }
        var idx = 0
        var running = 0L
        val result = LongArray(boundaries.size)
        boundaries.forEachIndexed { i, boundary ->
            while (idx < sorted.size && !sorted[idx].ts.isAfter(boundary)) {
                running += sorted[idx].amount
                idx++
            }
            result[i] = running
        }
        return result
    }

    private fun valueUsdc(balance: Long, priceRaw: Long): Long =
        BigDecimal.valueOf(balance).multiply(BigDecimal.valueOf(priceRaw))
            .divide(BigDecimal.valueOf(PRICE_SCALE), 0, RoundingMode.DOWN)
            .longValueExact()

    private fun OffsetDateTime.utcDate(): LocalDate = withOffsetSameInstant(ZoneOffset.UTC).toLocalDate()

    /** Replaces the mint's rows dated [fromDate] or later (all of them when null) with [rows]. */
    private fun rewriteSnapshots(
        tx: DSLContext,
        mintKey: PublicKey,
        fromDate: LocalDate?,
        rows: List<DailyRow>,
    ) {
        tx.deleteFrom(INVESTOR_PNL_DAILY_SNAPSHOT)
            .where(INVESTOR_PNL_DAILY_SNAPSHOT.VTOKEN_MINT.eq(mintKey))
            .and(fromDate?.let { INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE.ge(it) } ?: DSL.noCondition())
            .execute()

        if (rows.isEmpty()) return

        val inserts: List<Query> = rows.map { row ->
            tx.insertInto(INVESTOR_PNL_DAILY_SNAPSHOT)
                .set(INVESTOR_PNL_DAILY_SNAPSHOT.INVESTOR, PublicKey.fromBase58Encoded(row.investor))
                .set(INVESTOR_PNL_DAILY_SNAPSHOT.VTOKEN_MINT, mintKey)
                .set(INVESTOR_PNL_DAILY_SNAPSHOT.SNAPSHOT_DATE, row.date)
                .set(INVESTOR_PNL_DAILY_SNAPSHOT.VTOKEN_BALANCE_RAW, row.balanceRaw)
                .set(INVESTOR_PNL_DAILY_SNAPSHOT.PRICE_RAW, row.priceRaw)
                .set(INVESTOR_PNL_DAILY_SNAPSHOT.VALUE_USDC_RAW, row.valueUsdcRaw)
                .set(INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_DEPOSITS_SETTLED_USDC_RAW, row.cumulativeDepositsUsdcRaw)
                .set(
                    INVESTOR_PNL_DAILY_SNAPSHOT.CUMULATIVE_REDEMPTIONS_SETTLED_USDC_RAW,
                    row.cumulativeRedemptionsUsdcRaw,
                )
        }
        tx.batch(inserts).execute()
    }

    private companion object {
        const val PRICE_SCALE = 1_000_000L

        /** Bump when the projection logic changes: stored snapshots are then rebuilt in full once. */
        const val PROJECTION_VERSION = 1L
    }
}
