package com.corda.investorgateway

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class HypernativeReputationRequest(
    val addresses: List<String>,
    val screenerPolicyId: String? = null,
)

@Serializable
data class HypernativeReputationEnvelope(
    val success: Boolean? = null,
    val data: List<HypernativeAddressReputation>? = null,
    val error: JsonElement? = null,
    val version: String? = null,
    val service: String? = null,
)

@Serializable
data class HypernativeAddressReputation(
    val address: String,
    val recommendation: String? = null,
    val severity: String? = null,
    val totalIncomingUsd: Double? = null,
    val policyId: String? = null,
    val timestamp: String? = null,
    val flags: List<HypernativeFlag> = emptyList(),
)

@Serializable
data class HypernativeFlag(
    val title: String? = null,
    val flagId: String? = null,
    val chain: String? = null,
    val severity: String? = null,
    val lastUpdate: String? = null,
    val events: List<HypernativeFlagEvent> = emptyList(),
    val exposures: List<HypernativeFlagExposure> = emptyList(),
)

@Serializable
data class HypernativeFlagEvent(
    val eventId: String? = null,
    val address: String? = null,
    val chain: String? = null,
    val flagId: String? = null,
    val timestampEvent: String? = null,
    val txHash: String? = null,
    val direction: String? = null,
    val hop: Int? = null,
    val counterpartyAddress: String? = null,
    val counterpartyAlias: String? = null,
    val counterpartyFlagId: String? = null,
    val tokenSymbol: String? = null,
    val tokenAmount: Double? = null,
    val tokenUsdValue: Double? = null,
    val reason: String? = null,
    val source: String? = null,
    val originalFlaggedAddress: String? = null,
    val originalFlaggedAlias: String? = null,
    val originalFlaggedChain: String? = null,
)

@Serializable
data class HypernativeFlagExposure(
    val exposurePortion: Double? = null,
    val totalExposureUsd: Double? = null,
    val flaggedInteractions: List<HypernativeFlaggedInteraction> = emptyList(),
)

@Serializable
data class HypernativeFlaggedInteraction(
    val address: String? = null,
    val chain: String? = null,
    val alias: String? = null,
    val minHop: Int? = null,
    val totalExposureUsd: Double? = null,
)
