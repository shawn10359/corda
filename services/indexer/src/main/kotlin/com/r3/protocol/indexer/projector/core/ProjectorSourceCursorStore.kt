package com.r3.protocol.indexer.projector.core

import com.r3.protocol.indexer.jooq.tables.references.PROJECTOR_SOURCE_CURSOR
import org.jooq.DSLContext
import org.jooq.Field
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import java.time.OffsetDateTime
import javax.sql.DataSource

/**
 * One tracked source table for a projector.
 *
 * @param name logical source-table key stored in `projector_source_cursor.source_table`.
 * @param maxId scalar field yielding `COALESCE(MAX(id), 0)` for the table (optionally mint-scoped).
 *   Covers INSERTs.
 * @param maxUpdatedAt scalar field yielding the table's latest "indexer updated" timestamp, or
 *   `null` for append-only tables. Covers in-place UPDATEs on mutable tables.
 * @param earliestChange builds a scalar field yielding the earliest business time (on-chain) among
 *   the rows inserted or updated after the given watermark, or NULL when none of them affects the
 *   projection. `null` means the source cannot say, and any change to it forces a full rebuild.
 */
class TrackedSource(
    val name: String,
    val maxId: Field<Long?>,
    val maxUpdatedAt: Field<OffsetDateTime?>? = null,
    val earliestChange: ((since: ProjectorSourceCursorStore.Watermark) -> Field<OffsetDateTime?>)? = null,
)

/**
 * Persisted per-(processor, source table) high-watermark cursor.
 *
 * Replaces the previous single `GREATEST(MAX(id))` change version, which could mask changes in a
 * lower-id table and never observed in-place UPDATEs. Each source is compared against its own
 * recorded position, and mutable tables additionally compare an update timestamp.
 */
class ProjectorSourceCursorStore(private val dataSource: DataSource) {

    data class Watermark(val id: Long, val updatedAt: OffsetDateTime?)

    /** How much of a projection a recompute must rebuild, see [changeSince]. */
    sealed interface Change {
        /** No cursor yet, a projection version change, or a source that cannot narrow it down. */
        data object Full : Change

        /** Everything at or after [from] (on-chain time); anything earlier is still valid. */
        data class Since(val from: OffsetDateTime) : Change

        /** The sources moved, but none of the changed rows affects the projection. */
        data object None : Change
    }

    /** Cheap polling gate: true if any tracked source advanced beyond its recorded cursor. */
    fun hasNewWork(processorName: String, sources: List<TrackedSource>, projectionVersion: Long): Boolean {
        val dsl = DSL.using(dataSource, SQLDialect.POSTGRES)
        val stored = readCursors(dsl, processorName)
        if (stored[VERSION_ROW]?.id != projectionVersion) return true
        val current = currentPositions(dsl, sources)
        return sources.any { source ->
            val cur = current.getValue(source.name)
            val prev = stored[source.name]
            val idAdvanced = cur.id > (prev?.id ?: 0L)
            val updatedAtAdvanced = cur.updatedAt != null &&
                (prev?.updatedAt == null || cur.updatedAt.isAfter(prev.updatedAt))
            idAdvanced || updatedAtAdvanced
        }
    }

    /**
     * Reads the current `(maxId, maxUpdatedAt)` for every tracked source in a single round-trip.
     * Intended to be called at the start of the recompute transaction so the advanced watermark
     * never moves past data the recompute did not read.
     */
    fun currentPositions(dsl: DSLContext, sources: List<TrackedSource>): Map<String, Watermark> {
        val fields = sources.flatMap { source ->
            listOfNotNull(
                source.maxId.`as`(idAlias(source.name)),
                source.maxUpdatedAt?.`as`(tsAlias(source.name)),
            )
        }
        val record = dsl.select(fields).fetchOne()!!
        return sources.associate { source ->
            val id = record.get(idAlias(source.name), Long::class.java) ?: 0L
            val ts = source.maxUpdatedAt?.let { record.get(tsAlias(source.name), OffsetDateTime::class.java) }
            source.name to Watermark(id, ts)
        }
    }

    /**
     * The earliest point a recompute must rebuild from, judged from the rows each source changed
     * after its stored cursor. Reads live data, not data capped at the positions captured for
     * [advance]: a row changed after the capture only widens the rebuild, and the next poll sees
     * it again because the cursor never moves past the capture.
     */
    fun changeSince(
        tx: DSLContext,
        processorName: String,
        sources: List<TrackedSource>,
        projectionVersion: Long,
    ): Change {
        val stored = readCursors(tx, processorName)
        if (stored[VERSION_ROW]?.id != projectionVersion) return Change.Full
        if (sources.any { it.earliestChange == null || stored[it.name] == null }) return Change.Full

        val fields = sources.map { source ->
            source.earliestChange!!(stored.getValue(source.name)).`as`(tsAlias(source.name))
        }
        val record = tx.select(fields).fetchOne()!!
        val earliest = sources.mapNotNull { record.get(tsAlias(it.name), OffsetDateTime::class.java) }.minOrNull()
        return earliest?.let { Change.Since(it) } ?: Change.None
    }

    /**
     * Records the projection logic version the stored output was built with. Set outright, not
     * kept monotonic like the watermarks, so rolling the code back rebuilds once too.
     */
    fun writeVersion(tx: DSLContext, processorName: String, projectionVersion: Long) {
        tx.insertInto(PROJECTOR_SOURCE_CURSOR)
            .set(PROJECTOR_SOURCE_CURSOR.PROCESSOR_NAME, processorName)
            .set(PROJECTOR_SOURCE_CURSOR.SOURCE_TABLE, VERSION_ROW)
            .set(PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID, projectionVersion)
            .set(PROJECTOR_SOURCE_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
            .onConflict(PROJECTOR_SOURCE_CURSOR.PROCESSOR_NAME, PROJECTOR_SOURCE_CURSOR.SOURCE_TABLE)
            .doUpdate()
            .set(PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID, projectionVersion)
            .set(PROJECTOR_SOURCE_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
            .execute()
    }

    /** Upserts the cursor for each source to [positions], within the caller's transaction [tx]. */
    fun advance(tx: DSLContext, processorName: String, positions: Map<String, Watermark>) {
        positions.forEach { (sourceTable, watermark) ->
            tx.insertInto(PROJECTOR_SOURCE_CURSOR)
                .set(PROJECTOR_SOURCE_CURSOR.PROCESSOR_NAME, processorName)
                .set(PROJECTOR_SOURCE_CURSOR.SOURCE_TABLE, sourceTable)
                .set(PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID, watermark.id)
                .set(PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_UPDATED_AT, watermark.updatedAt)
                .set(PROJECTOR_SOURCE_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
                .onConflict(PROJECTOR_SOURCE_CURSOR.PROCESSOR_NAME, PROJECTOR_SOURCE_CURSOR.SOURCE_TABLE)
                .doUpdate()
                // GREATEST keeps the cursor monotonic; Postgres GREATEST ignores NULL timestamps.
                .set(
                    PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID,
                    DSL.greatest(
                        PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID,
                        DSL.excluded(PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID),
                    ),
                )
                .set(
                    PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_UPDATED_AT,
                    DSL.greatest(
                        PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_UPDATED_AT,
                        DSL.excluded(PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_UPDATED_AT),
                    ),
                )
                .set(PROJECTOR_SOURCE_CURSOR.UPDATED_AT, DSL.currentOffsetDateTime())
                .execute()
        }
    }

    private fun readCursors(dsl: DSLContext, processorName: String): Map<String, Watermark> = dsl.select(
        PROJECTOR_SOURCE_CURSOR.SOURCE_TABLE,
        PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID,
        PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_UPDATED_AT,
    )
        .from(PROJECTOR_SOURCE_CURSOR)
        .where(PROJECTOR_SOURCE_CURSOR.PROCESSOR_NAME.eq(processorName))
        .fetch()
        .associate { row ->
            row[PROJECTOR_SOURCE_CURSOR.SOURCE_TABLE]!! to Watermark(
                id = row[PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_ID] ?: 0L,
                updatedAt = row[PROJECTOR_SOURCE_CURSOR.LAST_PROCESSED_UPDATED_AT],
            )
        }

    private fun idAlias(name: String) = "${name}__max_id"

    private fun tsAlias(name: String) = "${name}__max_ts"

    private companion object {
        /**
         * Pseudo source row holding the projection version in `last_processed_id`; it shares the
         * table with the watermarks so deleting a processor's rows still forces a full rebuild.
         */
        const val VERSION_ROW = "__projection_version"
    }
}
