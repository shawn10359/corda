package com.r3.protocol.indexer.support

import com.r3.protocol.indexer.jooq.tables.CuratorProposalState.Companion.CURATOR_PROPOSAL_STATE
import com.r3.protocol.indexer.jooq.tables.IndexerCursor.Companion.INDEXER_CURSOR
import com.r3.protocol.indexer.jooq.tables.records.RawTransactionRecord
import com.r3.protocol.indexer.jooq.tables.references.DEPOSIT_EVENT
import com.r3.protocol.indexer.jooq.tables.references.RAW_TRANSACTION
import com.zaxxer.hikari.HikariDataSource
import org.jooq.DSLContext
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import software.sava.core.accounts.PublicKey

/**
 * Read helpers over the indexer's database for integration tests. Resolved as a test parameter by [PostgresExtension].
 */
class IndexerDatabase(val dataSource: HikariDataSource) {
    private val db: DSLContext = DSL.using(dataSource, SQLDialect.POSTGRES)

    fun isSignatureIndexed(signature: String): Boolean {
        return db.fetchExists(
            db.selectOne()
                .from(RAW_TRANSACTION)
                .where(RAW_TRANSACTION.SIGNATURE.eq(signature))
        )
    }

    fun rawTransaction(signature: String): RawTransactionRecord {
        return db.selectFrom(RAW_TRANSACTION)
            .where(RAW_TRANSACTION.SIGNATURE.eq(signature))
            .fetchSingle()
    }

    fun rawTransactionCount(): Int = db.fetchCount(RAW_TRANSACTION)

    fun failedTransactionCount(): Int = db.fetchCount(RAW_TRANSACTION, RAW_TRANSACTION.SUCCEEDED.isFalse)

    fun fetchRawMetadata(signature: String): String? {
        return db.select(RAW_TRANSACTION.METADATA)
            .from(RAW_TRANSACTION)
            .where(RAW_TRANSACTION.SIGNATURE.eq(signature))
            .fetchOne(RAW_TRANSACTION.METADATA)
            ?.data()
    }

    fun lastProcessedSlot(): Long {
        return db.select(INDEXER_CURSOR.LAST_PROCESSED_SLOT)
            .from(INDEXER_CURSOR)
            .where(INDEXER_CURSOR.ID.eq(1.toShort()))
            .fetchOne(INDEXER_CURSOR.LAST_PROCESSED_SLOT)
            ?: 0L
    }

    fun latestRawTransactionSlot(): Long {
        return db.select(RAW_TRANSACTION.SLOT)
            .from(RAW_TRANSACTION)
            .orderBy(RAW_TRANSACTION.SLOT.desc())
            .fetchAny(RAW_TRANSACTION.SLOT)
            ?: 0L
    }

    fun hasDepositCreatedForSignature(signature: String): Boolean {
        return db.fetchExists(
            db.selectOne()
                .from(DEPOSIT_EVENT)
                .where(DEPOSIT_EVENT.CREATED_SIGNATURE.eq(signature))
        )
    }

    fun loadDepositEventByCreatedSignature(signature: String): DerivedDepositRow? {
        return db.select(
            DEPOSIT_EVENT.VAULT,
            DEPOSIT_EVENT.INVESTOR,
            DEPOSIT_EVENT.PROPOSAL_ID,
            DEPOSIT_EVENT.USDC_AMOUNT_RAW,
        )
            .from(DEPOSIT_EVENT)
            .where(DEPOSIT_EVENT.CREATED_SIGNATURE.eq(signature))
            .fetchOne { row ->
                DerivedDepositRow(
                    vault = row.get(DEPOSIT_EVENT.VAULT)!!,
                    investor = row.get(DEPOSIT_EVENT.INVESTOR)!!,
                    proposalId = row.get(DEPOSIT_EVENT.PROPOSAL_ID)!!,
                    usdcAmountRaw = row.get(DEPOSIT_EVENT.USDC_AMOUNT_RAW)!!,
                )
            }
    }

    fun hasCuratorDepositForSignature(signature: String): Boolean {
        return db.fetchExists(
            db.selectOne()
                .from(CURATOR_PROPOSAL_STATE)
                .where(CURATOR_PROPOSAL_STATE.CREATED_SIGNATURE.eq(signature))
        )
    }

    fun loadCuratorDepositByCreatedSignature(signature: String): DerivedCuratorDepositRow? {
        return db.select(
            CURATOR_PROPOSAL_STATE.VAULT,
            CURATOR_PROPOSAL_STATE.INVESTOR,
            CURATOR_PROPOSAL_STATE.PROPOSAL_ID,
            CURATOR_PROPOSAL_STATE.DEPOSIT_USDC_AMOUNT_RAW,
            CURATOR_PROPOSAL_STATE.STATUS,
            CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE,
        )
            .from(CURATOR_PROPOSAL_STATE)
            .where(CURATOR_PROPOSAL_STATE.CREATED_SIGNATURE.eq(signature))
            .fetchOne { row ->
                DerivedCuratorDepositRow(
                    vault = row.get(CURATOR_PROPOSAL_STATE.VAULT)!!,
                    investor = row.get(CURATOR_PROPOSAL_STATE.INVESTOR)!!,
                    proposalId = row.get(CURATOR_PROPOSAL_STATE.PROPOSAL_ID)!!,
                    usdcAmountRaw = row.get(CURATOR_PROPOSAL_STATE.DEPOSIT_USDC_AMOUNT_RAW)!!,
                    status = row.get(CURATOR_PROPOSAL_STATE.STATUS)!!,
                    proposalType = row.get(CURATOR_PROPOSAL_STATE.PROPOSAL_TYPE)!!,
                )
            }
    }

    data class DerivedDepositRow(
        val vault: PublicKey,
        val investor: PublicKey,
        val proposalId: Long,
        val usdcAmountRaw: Long,
    )

    data class DerivedCuratorDepositRow(
        val vault: PublicKey,
        val investor: PublicKey,
        val proposalId: Long,
        val usdcAmountRaw: Long,
        val status: String,
        val proposalType: String,
    )
}
