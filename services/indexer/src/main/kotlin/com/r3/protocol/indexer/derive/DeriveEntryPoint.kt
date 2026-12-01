package com.r3.protocol.indexer.derive

import com.r3.protocol.indexer.VaultVtoken
import com.r3.protocol.indexer.VtokenPriceOracle
import com.r3.protocol.indexer.derive.dispatch.core.DeriveDispatcher
import com.r3.protocol.indexer.derive.dispatch.parsing.VaultEventFilter
import com.r3.protocol.indexer.derive.handlers.curator.CuratorHandler
import com.r3.protocol.indexer.derive.handlers.curator.CuratorProposalStateDbStore
import com.r3.protocol.indexer.derive.handlers.deposit.DepositDbRepository
import com.r3.protocol.indexer.derive.handlers.deposit.DepositHandler
import com.r3.protocol.indexer.derive.handlers.emergency.VaultEmergencyDeriveHandler
import com.r3.protocol.indexer.derive.handlers.emergency.VaultEmergencyEventDbStore
import com.r3.protocol.indexer.derive.handlers.price.ChainlinkPriceDeriveHandler
import com.r3.protocol.indexer.derive.handlers.price.VTokenPriceDeriveHandler
import com.r3.protocol.indexer.derive.handlers.price.VTokenPriceEventDbStore
import com.r3.protocol.indexer.derive.handlers.redemption.RedemptionDbRepository
import com.r3.protocol.indexer.derive.handlers.redemption.RedemptionHandler
import com.r3.protocol.indexer.derive.handlers.vtoken.VTokenBalanceChangeDbStore
import com.r3.protocol.indexer.derive.handlers.vtoken.VTokenBalanceChangeHandler
import com.r3.protocol.indexer.derive.handlers.whitelist.VaultWhitelistDeriveHandler
import com.r3.protocol.indexer.derive.handlers.whitelist.VaultWhitelistEventDbStore
import com.r3.protocol.indexer.derive.source.db.DeriveDispatcherCursorDbStore
import com.r3.protocol.indexer.derive.source.db.SucceededRawTransactionDbStore
import com.r3.protocol.indexer.projector.pnl.InvestorPnlDbStore
import com.r3.protocol.indexer.projector.pnl.InvestorPnlProjector
import com.zaxxer.hikari.HikariDataSource
import software.sava.core.accounts.PublicKey

/**
 * Builds and starts the derive subsystem for the indexer.
 *
 * @param dataSource shared application data source used by derive readers and writers.
 * @return a composite [DeriveWorker] that covers the dispatcher and the per-mint PnL projectors.
 */
fun startDerivationPipeline(
    dataSource: HikariDataSource,
    vaultProgramId: PublicKey,
    vtokenMints: List<VaultVtoken>,
    vtokenPriceOracles: List<VtokenPriceOracle>,
): CompositeDeriveWorker {
    val priceEventStore = VTokenPriceEventDbStore(dataSource)

    val handlers = arrayListOf(
        DepositHandler(DepositDbRepository()),
        RedemptionHandler(RedemptionDbRepository()),
        CuratorHandler(CuratorProposalStateDbStore(), vaultProgramId),
        VaultEmergencyDeriveHandler(VaultEmergencyEventDbStore()),
        VaultWhitelistDeriveHandler(VaultWhitelistEventDbStore()),
    )

    vtokenMints.mapTo(handlers) { VTokenPriceDeriveHandler(priceEventStore, it.vault, it.vtokenMint) }
    vtokenMints.mapTo(handlers) { VTokenBalanceChangeHandler(VTokenBalanceChangeDbStore(), it.vtokenMint) }
    vtokenPriceOracles.mapTo(handlers) { ChainlinkPriceDeriveHandler(priceEventStore, it) }

    val deriveProcessor = DeriveDispatcher(
        rawTransactionSource = SucceededRawTransactionDbStore(dataSource),
        cursorStore = DeriveDispatcherCursorDbStore(dataSource),
        processorName = "deposit",
        handlers = handlers,
        vaultProgramId = vaultProgramId,
        eventFilter = VaultEventFilter(vtokenMints.map { it.vault }.toSet()),
        transactionDataSource = dataSource,
    )
    deriveProcessor.start()

    val pnlProjectors = vtokenMints.map { vault ->
        InvestorPnlProjector(InvestorPnlDbStore(dataSource), vault.vault, vault.vtokenMint)
    }
    pnlProjectors.forEach { it.start() }

    return CompositeDeriveWorker(mutableListOf(deriveProcessor) + pnlProjectors)
}
