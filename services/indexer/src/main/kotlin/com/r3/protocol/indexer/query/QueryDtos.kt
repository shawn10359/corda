package com.r3.protocol.indexer.query

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class PaginatedResponse<T>(
    val total: Long,
    val limit: Int,
    val offset: Int,
    val items: List<T>,
)

@Serializable
data class CountedItemsResponse<T>(
    val items: List<T>,
    val count: Int,
)

@Serializable
data class DepositEventDto(
    val id: String,
    val investor: String,
    @SerialName("proposal_id")
    @Serializable(with = UnsignedLongAsStringSerializer::class)
    val proposalId: Long,
    @SerialName("batch_snapshot_id")
    val batchSnapshotId: Long?,
    @SerialName("usdc_amount_raw")
    val usdcAmountRaw: Long,
    @SerialName("settled_vtokens_minted_raw")
    val settledVtokensMintedRaw: Long?,
    @SerialName("investment_settled_fee_profit_raw")
    val investmentSettledFeeProfitRaw: Long?,
    @SerialName("created_activity_id")
    val createdActivityId: String?,
    @SerialName("settled_activity_id")
    val settledActivityId: String?,
    @SerialName("created_signature")
    val createdSignature: String?,
    @SerialName("settled_signature")
    val settledSignature: String?,
    @SerialName("on_chain_deposit_timestamp")
    val onChainDepositTimestamp: String?,
    @SerialName("on_chain_settlement_timestamp")
    val onChainSettlementTimestamp: String?,
    @SerialName("indexer_deposit_timestamp")
    val indexerDepositTimestamp: String?,
    @SerialName("indexer_settlement_timestamp")
    val indexerSettlementTimestamp: String?,
    @SerialName("netted_usdc_raw")
    val nettedUsdcRaw: Long = 0,
    @SerialName("remaining_usdc_raw")
    val remainingUsdcRaw: Long = 0,
    val settled: Boolean,
    /** Rejected by the curator and refunded; never settles, so it is not pending either. */
    val rejected: Boolean = false,
)

@Serializable
data class RedemptionEventDto(
    val id: String,
    val investor: String,
    @SerialName("proposal_id")
    @Serializable(with = UnsignedLongAsStringSerializer::class)
    val proposalId: Long,
    @SerialName("batch_snapshot_id")
    val batchSnapshotId: Long?,
    @SerialName("vtoken_amount_raw")
    val vtokenAmountRaw: Long,
    @SerialName("usdc_expected_raw")
    val usdcExpectedRaw: Long,
    @SerialName("settled_vtokens_burned_raw")
    val settledVtokensBurnedRaw: Long?,
    @SerialName("settled_usdc_paid_raw")
    val settledUsdcPaidRaw: Long?,
    @SerialName("settled_vtoken_price_raw")
    val settledVtokenPriceRaw: Long?,
    @SerialName("redemption_settled_exit_fee_raw")
    val redemptionSettledExitFeeRaw: Long?,
    @SerialName("created_activity_id")
    val createdActivityId: String?,
    @SerialName("settled_activity_id")
    val settledActivityId: String?,
    @SerialName("created_signature")
    val createdSignature: String?,
    @SerialName("settled_signature")
    val settledSignature: String?,
    @SerialName("cancelled_activity_id")
    val cancelledActivityId: String?,
    @SerialName("on_chain_created_timestamp")
    val onChainCreatedTimestamp: String?,
    @SerialName("on_chain_settled_timestamp")
    val onChainSettledTimestamp: String?,
    @SerialName("on_chain_cancelled_timestamp")
    val onChainCancelledTimestamp: String?,
    @SerialName("indexer_created_timestamp")
    val indexerCreatedTimestamp: String?,
    @SerialName("indexer_settled_timestamp")
    val indexerSettledTimestamp: String?,
    @SerialName("indexer_cancelled_timestamp")
    val indexerCancelledTimestamp: String?,
    @SerialName("netted_vtokens_raw")
    val nettedVtokensRaw: Long = 0,
    @SerialName("remaining_vtokens_raw")
    val remainingVtokensRaw: Long = 0,
    val settled: Boolean,
)

@Serializable
data class InvestorSummaryDto(
    val investor: String,
    @SerialName("total_invested_raw")
    val totalInvestedRaw: Long = 0,
    @SerialName("pending_deposits_raw")
    val pendingDepositsRaw: Long = 0,
    @SerialName("total_settled_deposit_raw")
    val totalSettledDepositRaw: Long = 0,
    @SerialName("total_minted_vtokens_raw")
    val totalMintedVtokensRaw: Long = 0,
    @SerialName("total_redemption_requested_raw")
    val totalRedemptionRequestedRaw: Long = 0,
    @SerialName("pending_redemption_raw")
    val pendingRedemptionRaw: Long = 0,
    @SerialName("total_redeemed_raw")
    val totalRedeemedRaw: Long = 0,
)

@Serializable
data class InvestorPnlDailyPointDto(
    val date: String,
    @SerialName("value_usdc_raw")
    val valueUsdcRaw: Long,
    @SerialName("cumulative_deposits_settled_usdc_raw")
    val cumulativeDepositsSettledUsdcRaw: Long,
    @SerialName("cumulative_redemptions_settled_usdc_raw")
    val cumulativeRedemptionsSettledUsdcRaw: Long,
)

@Serializable
data class InvestorPnlDailySeriesDto(
    val investor: String,
    val mint: String,
    val window: String,
    val windows: InvestorPnlWindowsDto,
    val points: List<InvestorPnlDailyPointDto>,
)

/**
 * All three supported windows' summaries at once, computed server-side from the same rows
 * [com.r3.protocol.indexer.query.QueryRepository.getInvestorPnlDaily] fetches for `points` —
 * regardless of which window was requested via `?window=`. The single place this "start row
 * relative to end" rule is computed: a caller (corda-rr) that used to reimplement the 5-business-
 * day/30-day window rules itself just to build these same summaries client-side can read them
 * here instead, so the two implementations can't quietly drift apart.
 */
@Serializable
data class InvestorPnlWindowsDto(
    @SerialName("last_5_business_days")
    val last5BusinessDays: InvestorPnlWindowSummaryDto,
    @SerialName("last_30_days")
    val last30Days: InvestorPnlWindowSummaryDto,
    @SerialName("last_365_days")
    val last365Days: InvestorPnlWindowSummaryDto,
)

@Serializable
data class InvestorPnlWindowSummaryDto(
    val available: Boolean,
    @SerialName("start_date")
    val startDate: String? = null,
    @SerialName("end_date")
    val endDate: String? = null,
    @SerialName("start_value_usdc_raw")
    val startValueUsdcRaw: Long? = null,
    @SerialName("end_value_usdc_raw")
    val endValueUsdcRaw: Long? = null,
    @SerialName("deposits_settled_usdc_raw")
    val depositsSettledUsdcRaw: Long? = null,
    @SerialName("redemptions_settled_usdc_raw")
    val redemptionsSettledUsdcRaw: Long? = null,
    @SerialName("pnl_usdc_raw")
    val pnlUsdcRaw: Long? = null,
)

@Serializable
data class ProcessorCursorDto(
    @SerialName("processor_name")
    val processorName: String,
    @SerialName("last_slot")
    val lastProcessedSlot: Long?,
    @SerialName("last_oder_in_slot")
    val lastProcessedOrderInSlot: Long? = null,
    @SerialName("lag_slots")
    val lagSlots: Long? = null,
    val updated: String?,
)

@Serializable
data class IndexedActivityTypeCountDto(
    val program: String,
    @SerialName("activity_type")
    val activityType: String,
    val count: Long,
    @SerialName("last_slot")
    val lastSlot: Long,
)

/** One UTC day's NAV of a vToken; see [com.r3.protocol.indexer.derive.handlers.price.DailyNav]. */
@Serializable
data class VTokenDailyNavDto(
    val date: String,
    @SerialName("price_raw")
    val priceRaw: Long,
    /** `UpdateChainlinkStreamCache` when the oracle priced the day, else the settlement's event type. */
    @SerialName("source_event_type")
    val sourceEventType: String,
    /** When the day's last price of any kind was recorded. */
    val timestamp: String,
)

@Serializable
data class VTokenDailyNavResponse(
    val mint: String,
    val items: List<VTokenDailyNavDto>,
)

@Serializable
data class VTokenPriceEventDto(
    val id: String,
    val mint: String,
    @SerialName("price_raw")
    val priceRaw: Long,
    @SerialName("source_event_type")
    val sourceEventType: String,
    val signature: String?,
    val slot: Long?,
    @SerialName("on_chain_timestamp")
    val onChainTimestamp: String?,
    @SerialName("indexer_updated_at")
    val indexerUpdatedAt: String?,
)

@Serializable
data class VTokenOwnerFinalBalanceDto(
    val owner: String,
    @SerialName("post_balance_raw")
    val postBalanceRaw: Long,
    val signature: String,
    val slot: Long,
    @SerialName("on_chain_timestamp")
    val onChainTimestamp: String?,
    @SerialName("indexer_updated_at")
    val indexerUpdatedAt: String?,
)

@Serializable
data class VTokenTotalBalanceDto(
    val mint: String,
    @SerialName("total_balance_raw")
    val totalBalanceRaw: Long,
    @SerialName("owners_count")
    val ownersCount: Long,
)

@Serializable
data class CuratorProposalStateDto(
    val id: String,
    val vault: String,
    @SerialName("proposal_type")
    val proposalType: String,
    @SerialName("proposal_account")
    val proposalAccount: String,
    @SerialName("proposal_id")
    val proposalId: Long,
    val investor: String?,
    val status: String,
    @SerialName("batch_snapshot_id")
    val batchSnapshotId: Long?,
    @SerialName("batch_snapshot_account")
    val batchSnapshotAccount: String?,
    @SerialName("created_activity_id")
    val createdActivityId: String?,
    @SerialName("offramped_activity_id")
    val offrampedActivityId: String?,
    @SerialName("settled_activity_id")
    val settledActivityId: String?,
    @SerialName("cancelled_activity_id")
    val cancelledActivityId: String?,
    @SerialName("created_signature")
    val createdSignature: String?,
    @SerialName("offramped_signature")
    val offrampedSignature: String?,
    @SerialName("settled_signature")
    val settledSignature: String?,
    @SerialName("cancelled_signature")
    val cancelledSignature: String?,
    @SerialName("usdc_tx_signature")
    val usdcTxSignature: String?,
    @SerialName("deposit_usdc_amount_raw")
    val depositUsdcAmountRaw: Long?,
    @SerialName("redemption_vtoken_amount_raw")
    val redemptionVtokenAmountRaw: Long?,
    @SerialName("redemption_expected_usdc_raw")
    val redemptionExpectedUsdcRaw: Long?,
    @SerialName("offramped_usdc_raw")
    val offrampedUsdcRaw: Long?,
    @SerialName("settled_usdc_raw")
    val settledUsdcRaw: Long?,
    @SerialName("settled_vtokens_minted_raw")
    val settledVtokensMintedRaw: Long?,
    @SerialName("settlement_fee_profit_raw")
    val settlementFeeProfitRaw: Long?,
    @SerialName("settled_vtokens_burned_raw")
    val settledVtokensBurnedRaw: Long?,
    @SerialName("settled_usdc_paid_raw")
    val settledUsdcPaidRaw: Long?,
    @SerialName("settled_vtoken_price_raw")
    val settledVtokenPriceRaw: Long?,
    @SerialName("redemption_exit_fee_raw")
    val redemptionExitFeeRaw: Long?,
    @SerialName("netted_usdc_raw")
    val nettedUsdcRaw: Long,
    @SerialName("matched_usdc_raw")
    val matchedUsdcRaw: Long,
    @SerialName("on_chain_created_timestamp")
    val onChainCreatedTimestamp: String?,
    @SerialName("on_chain_offramped_timestamp")
    val onChainOfframpedTimestamp: String?,
    @SerialName("on_chain_settlement_timestamp")
    val onChainSettlementTimestamp: String?,
    @SerialName("on_chain_cancelled_timestamp")
    val onChainCancelledTimestamp: String?,
    @SerialName("snapshot_sealed_timestamp")
    val snapshotSealedTimestamp: String?,
    @SerialName("snapshot_finalized_timestamp")
    val snapshotFinalizedTimestamp: String?,
    @SerialName("indexer_created_at")
    val indexerCreatedAt: String?,
    @SerialName("indexer_offramped_at")
    val indexerOfframpedAt: String?,
    @SerialName("indexer_settled_at")
    val indexerSettledAt: String?,
    @SerialName("indexer_cancelled_at")
    val indexerCancelledAt: String?,
    @SerialName("indexer_updated_at")
    val indexerUpdatedAt: String?,
)

@Serializable
data class CuratorBatchSnapshotMemberDto(
    val id: String,
    val vault: String,
    @SerialName("batch_snapshot_id")
    val batchSnapshotId: Long,
    @SerialName("batch_snapshot_account")
    val batchSnapshotAccount: String,
    @SerialName("proposal_account")
    val proposalAccount: String,
    @SerialName("proposal_type")
    val proposalType: String,
    @SerialName("proposal_id")
    val proposalId: Long?,
    val investor: String?,
    @SerialName("amount_raw")
    val amountRaw: Long?,
    @SerialName("expected_amount_raw")
    val expectedAmountRaw: Long?,
    @SerialName("batch_created_at")
    val batchCreatedAt: String?,
    @SerialName("batch_sealed_at")
    val batchSealedAt: String?,
    @SerialName("batch_finalized_at")
    val batchFinalizedAt: String?,
    @SerialName("indexed_at")
    val indexedAt: String?,
)

@Serializable
data class VaultEmergencyEventDto(
    val id: String,
    val signature: String,
    val slot: Long,
    val vault: String,
    @SerialName("event_type")
    val eventType: String,
    val deposits: Boolean?,
    val redemptions: Boolean?,
    @SerialName("engaged_by")
    val engagedBy: String?,
    @SerialName("lifted_by")
    val liftedBy: String?,
    @SerialName("on_chain_timestamp")
    val onChainTimestamp: String?,
    @SerialName("indexer_updated_at")
    val indexerUpdatedAt: String?,
)

@Serializable
data class VaultWhitelistEventDto(
    val id: String,
    val signature: String,
    val slot: Long,
    val vault: String,
    val owner: String,
    @SerialName("event_type")
    val eventType: String,
    @SerialName("on_chain_timestamp")
    val onChainTimestamp: String?,
    @SerialName("indexer_updated_at")
    val indexerUpdatedAt: String?,
)
