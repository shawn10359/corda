package com.r3.protocol.indexer.support

import com.r3.corda.lib.solana.core.AccountManagement
import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.corda.lib.solana.core.SolanaClient.Companion.waitForConfirmation
import com.r3.corda.lib.solana.core.SolanaTransactionException
import com.r3.corda.lib.solana.core.SolanaUtils
import com.r3.corda.lib.solana.core.tokens.TokenManagement
import com.r3.corda.lib.solana.core.tokens.TokenProgram
import com.r3.protocol.indexer.idl.oracle_wrapper.OracleWrapper
import com.r3.protocol.indexer.idl.oracle_wrapper.types.OracleType
import com.r3.protocol.indexer.idl.oracle_wrapper.types.OracleWrapperParams
import com.r3.protocol.indexer.idl.vault.Vault
import com.r3.protocol.indexer.idl.vault.types.AttestationWitness
import com.r3.protocol.indexer.idl.vault.types.CreateProposalParams
import com.r3.protocol.indexer.idl.vault.types.InitializeVaultParams
import com.r3.protocol.indexer.idl.vault.types.ResumeParams
import org.assertj.core.api.Assertions.assertThatExceptionOfType
import software.sava.core.accounts.PublicKey
import software.sava.core.accounts.Signer
import software.sava.core.accounts.SolanaAccounts
import software.sava.core.accounts.token.Mint
import software.sava.core.encoding.ByteUtil.putInt16LE
import software.sava.core.tx.Instruction
import software.sava.rpc.json.http.client.SolanaRpcClient
import software.sava.solana.programs.clients.NativeProgramAccountClient
import software.sava.solana.programs.token.AssociatedTokenProgram
import software.sava.solana.programs.token.TokenProgram.initializeMint2
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.SecureRandom
import kotlin.text.Charsets.US_ASCII

/**
 * Submits real vault transactions to a running validator. A fixture owns one USDC mint and the authority that minted
 * it, created on first use and shared across every vault it makes, so a fixture is scoped to a single test.
 *
 * Vault setup is split: [newVault] builds an uninitialized [TestVault] (its keypairs and derived addresses, with no
 * vault state on-chain), [TestVault.initialize] creates the vault's supporting accounts and runs the `initialize_vault`
 * transaction (returning its signature), and [initializeNewVault] does both. A test that needs the init signature uses
 * [newVault] then [TestVault.initialize]; one that just needs a ready vault uses [initializeNewVault].
 */
class VaultFixture(
    private val client: SolanaClient,
    private val initAuthority: Signer,
    private val vaultProgram: Vault = Vault(),
) {
    private val tokens = TokenManagement(client)
    private val accounts = AccountManagement(client)

    private val mintAuthority: Signer by lazy { accounts.fundNewAccount(10) }

    val stablecoinMint: PublicKey by lazy {
        tokens.createToken(
            payer = mintAuthority,
            tokenProgram = TokenProgram.TOKEN,
            mintAuthority = mintAuthority.publicKey(),
            decimals = USDC_DECIMALS,
        )
    }

    /**
     * Builds an uninitialized [TestVault]: uses the fixture's shared init authority and pre-generates the keypairs
     * (compliance authority, fee and offramp owners, vToken mint) so every address is known up front. The vault's
     * accounts are not created on-chain until [TestVault.initialize].
     */
    fun newVault(vaultId: Long = SecureRandom().nextLong()): TestVault {
        // Every vault shares the protocol config's pinned `init_authority` — `initialize_vault` requires
        // `config.init_authority == authority`, and the config is a singleton bootstrapped by [VaultExtension].
        return TestVault(vaultId, initAuthority)
    }

    /** Creates a vault and runs its `initialize_vault` transaction. */
    fun initializeNewVault(
        vaultId: Long = SecureRandom().nextLong(),
        minInvestmentRaw: Long = MIN_INVESTMENT_RAW,
        entryFeeBps: Short = 0,
        exitFeeBps: Short = 0,
        priceToleranceBps: Short = PRICE_TOLERANCE_BPS,
    ): TestVault {
        val testVault = newVault(vaultId)
        testVault.initialize(minInvestmentRaw, entryFeeBps, exitFeeBps, priceToleranceBps)
        return testVault
    }

    private fun buildInvestmentAttestationMessage(
        vault: PublicKey,
        investor: PublicKey,
        amount: Long,
        requestId: Long,
        witness: AttestationWitness,
    ): ByteArray = ByteArrayOutputStream().apply {
        write(COMPLIANCE_DOMAIN)
        write(vaultProgram.programId().toByteArray())
        write(vault.toByteArray())
        write(investor.toByteArray())
        write(AttestationAction.INVESTMENT.wireValue)
        writeLongLe(amount)
        writeLongLe(requestId)
        writeLongLe(witness.expiresAt)
        write(witness.nonce)
    }.toByteArray()

    // TODO Use sava-clients-spl
    private fun createEd25519Instruction(signer: Signer, message: ByteArray): Instruction {
        val publicKey = signer.publicKey().toByteArray()
        val signature = signer.sign(message)

        val publicKeyOffset = ED25519_DATA_START
        val signatureOffset = publicKeyOffset + PUBLIC_KEY_LENGTH
        val messageOffset = signatureOffset + ED25519_SIGNATURE_LENGTH
        val data = ByteArray(messageOffset + message.size)

        data[0] = 1
        data[1] = 0
        putInt16LE(data, 2, signatureOffset)
        putInt16LE(data, 4, U16_MAX)
        putInt16LE(data, 6, publicKeyOffset)
        putInt16LE(data, 8, U16_MAX)
        putInt16LE(data, 10, messageOffset)
        putInt16LE(data, 12, message.size)
        putInt16LE(data, 14, U16_MAX)
        publicKey.copyInto(data, destinationOffset = publicKeyOffset)
        signature.copyInto(data, destinationOffset = signatureOffset)
        message.copyInto(data, destinationOffset = messageOffset)

        return Instruction.createInstruction(SolanaAccounts.MAIN_NET.ed25519Program(), emptyList(), data)
    }

    private fun ByteArrayOutputStream.writeLongLe(value: Long) {
        write(ByteBuffer.allocate(Long.SIZE_BYTES).order(ByteOrder.LITTLE_ENDIAN).putLong(value).array())
    }

    /** A vault scoped to the fixture. [newVault] builds it uninitialized; [initialize] brings it on-chain. */
    inner class TestVault internal constructor(val vaultId: Long, val authority: Signer) {
        val complianceAuthority: Signer = SolanaUtils.randomSigner()

        val feeRecipient: Signer = SolanaUtils.randomSigner()

        val offrampDestination: Signer = SolanaUtils.randomSigner()

        private val vtokenMintSigner: Signer = SolanaUtils.randomSigner()

        val vtokenMint: PublicKey get() = vtokenMintSigner.publicKey()

        val vaultPda: PublicKey get() = vaultProgram.vaultPda(vaultId).publicKey()

        val usdcAta: PublicKey get() = TokenManagement.getAssociatedTokenAccountAddress(stablecoinMint, vaultPda)

        val vtokenAta: PublicKey get() = TokenManagement.getAssociatedTokenAccountAddress(vtokenMint, vaultPda)

        fun createOracleWrapper(wrapperId: Long, admin: Signer): Pair<PublicKey, PublicKey> {
            val oracleWrapper = OracleWrapper()
            val oracleWrapperConfig = oracleWrapper.oracleWrapperPda(wrapperId)
            val priceFeedPda = oracleWrapper.priceFeedPda(wrapperId)
            val feedId = "0009df89c92184ed9d554ad42f8e8946894af1009f83d8355d99f7f2515b8ecd".hexToByteArray()

            val instruction = oracleWrapper
                .initializePullCache()
                .instruction(
                    OracleWrapperParams(
                        wrapperId,
                        3600,
                        OracleType.ChainLinkStreamCacheV9,
                        feedId,
                    ),
                    admin.publicKey(),
                    admin.publicKey(),
                )
            client.sendAndConfirm(
                {
                    it.createTransaction(instruction)
                },
                admin,
            )
            return Pair(oracleWrapperConfig.publicKey(), priceFeedPda.publicKey())
        }

        /**
         * Creates the vault's supporting accounts (fee and offramp token accounts, the vToken mint), then runs
         * `initialize_vault` — bundling the vault ATAs and the oracle wrapper in test mode — and returns its signature.
         */
        fun initialize(
            minInvestmentRaw: Long = MIN_INVESTMENT_RAW,
            entryFeeBps: Short = 0,
            exitFeeBps: Short = 0,
            priceToleranceBps: Short = PRICE_TOLERANCE_BPS,
        ): String {
            val feeRecipientAta = createUscAta(feeRecipient.publicKey())
            val offrampDestinationAta = createUscAta(offrampDestination.publicKey())

            val (vTokenOracleWrapperConfig, vTokenFeed) = createOracleWrapper(SecureRandom().nextLong(), authority)
            val (stablecoinOracleWrapperConfig, stablecoinFeed) = createOracleWrapper(
                SecureRandom().nextLong(),
                authority,
            )

            // One atomic transaction that brings the vault online:
            //  1. create the vToken mint account, and
            //  2. initialize it with the vault PDA as both mint and freeze authority,
            //  3. create the vault's USDC ATA,
            //  4. create the vault's vToken ATA,
            //  5. run initialize_vault,
            //  6. create its fee escrow, and
            //  7. open it for deposits and redemptions.
            return client.sendAndConfirm(
                {
                    it.createTransaction(
                        listOf(
                            createVtokenMintAccountInstruction(it),
                            initializeVtokenMintInstruction(),
                            vaultAtaInstruction(stablecoinMint, usdcAta),
                            vaultAtaInstruction(vtokenMint, vtokenAta),
                            buildInitializeVaultInstruction(
                                params = InitializeVaultParams(
                                    vaultId,
                                    complianceAuthority.publicKey(),
                                    minInvestmentRaw,
                                    entryFeeBps,
                                    exitFeeBps,
                                    priceToleranceBps,
                                    // Default oracle configs: initialize_vault skips oracle
                                    // validation, so this fixture wires no oracle (it never prices).
                                    vTokenOracleWrapperConfig,
                                    vTokenFeed,
                                    stablecoinOracleWrapperConfig,
                                    stablecoinFeed,
                                ),
                                feeRecipientAta = feeRecipientAta,
                                offrampDestinationAta = offrampDestinationAta,
                                vTokenOracleWrapperConfig = vTokenOracleWrapperConfig,
                                stablecoinOracleWrapperConfig = stablecoinOracleWrapperConfig,
                            ),
                            // Create the vault's fee-escrow PDA in the same atomic transaction,
                            // right after initialize_vault creates the vault it derives from. It
                            // is a separate instruction (its ["fee_escrow", vault] seed resolves
                            // only against a caller-supplied vault) and must exist before any
                            // deposit, which transfers the entry fee into it. fee_escrow is
                            // auto-derived from its seeds, so it is not a caller-supplied account.
                            vaultProgram.initializeFeeEscrow().instruction(
                                vaultPda,
                                authority.publicKey(),
                                stablecoinMint,
                            ),
                            // initialize_vault creates the vault paused, so open it here
                            vaultProgram.resume().instruction(
                                ResumeParams(true, true),
                                vaultPda,
                                authority.publicKey(),
                            ),
                        )
                    )
                },
                authority,
                listOf(vtokenMintSigner),
            ).signature
        }

        /** Rent-exempt account for the vToken mint, sized for [Mint]. */
        private fun createVtokenMintAccountInstruction(programClient: NativeProgramAccountClient): Instruction {
            val rentExemption = client.call(SolanaRpcClient::getMinimumBalanceForRentExemption, Mint.BYTES.toLong())
            return programClient.createAccount(
                vtokenMint,
                rentExemption,
                Mint.BYTES.toLong(),
                TokenProgram.TOKEN.programId,
            )
        }

        /** Hands the vault PDA both mint and freeze authority over the vToken mint. */
        private fun initializeVtokenMintInstruction(): Instruction {
            return initializeMint2(
                TokenProgram.TOKEN.invokedAccount(),
                vtokenMint,
                USDC_DECIMALS,
                vaultPda,
                vaultPda,
            )
        }

        private fun buildInitializeVaultInstruction(
            params: InitializeVaultParams,
            feeRecipientAta: PublicKey,
            offrampDestinationAta: PublicKey,
            vTokenOracleWrapperConfig: PublicKey,
            stablecoinOracleWrapperConfig: PublicKey,
        ): Instruction {
            return vaultProgram.initializeVault().instruction(
                params,
                authority.publicKey(),
                authority.publicKey(),
                stablecoinMint,
                vtokenMint,
                usdcAta,
                vtokenAta,
                feeRecipientAta,
                offrampDestinationAta,
                // vtokenOracleConfig / stablecoinOracleConfig — unchecked when configs
                // are default (address-pinned to the params above).
                vTokenOracleWrapperConfig,
                stablecoinOracleWrapperConfig,
            )
        }

        private fun vaultAtaInstruction(mint: PublicKey, ata: PublicKey): Instruction {
            return AssociatedTokenProgram.createATAForProgram(
                true,
                SolanaAccounts.MAIN_NET,
                authority.publicKey(),
                ata,
                vaultPda,
                mint,
                TokenProgram.TOKEN.programId,
            )
        }

        fun createUscAta(accountOwner: PublicKey): PublicKey {
            return tokens.createAssociatedTokenAccount(authority, stablecoinMint, accountOwner)
        }

        fun whitelistInvestor(investor: Signer = accounts.fundNewAccount(10)): Signer {
            client.sendAndConfirm(
                {
                    it.createTransaction(
                        vaultProgram.addToVtokenWhitelist().instruction(
                            investor.publicKey(),
                            vaultPda,
                            authority.publicKey(),
                            authority.publicKey(),
                            vtokenMint,
                        )
                    )
                },
                authority,
            )
            return investor
        }

        /** Whitelists and funds [investor] if not supplied, then submits a `create_investment_proposal`. */
        fun submitDepositProposal(
            usdcAmountRaw: Long = DEFAULT_DEPOSIT_USDC_RAW,
            proposalId: Long = 1L,
            investor: Signer = whitelistInvestor(),
        ): String {
            require(usdcAmountRaw > 0) { "usdcAmountRaw must be positive" }
            require(proposalId >= 0) { "proposalId must be non-negative" }
            return client.sendAndConfirm(
                { it.createTransaction(proposalInstructions(investor, usdcAmountRaw, proposalId)) },
                investor,
            ).signature
        }

        /**
         * Submits a `create_investment_proposal` for less than the vault's minimum investment. The program rejects it
         * with `BelowMinimumInvestment`, but the transaction still lands in a block as a failure — exercising
         * ingestion of failed transactions. Returns the failed transaction's signature.
         */
        fun submitDepositProposalBelowMinimum(
            usdcAmountRaw: Long = BELOW_MINIMUM_USDC_RAW,
            proposalId: Long = 1L,
            investor: Signer = whitelistInvestor(),
        ): String {
            require(usdcAmountRaw in 1 until MIN_INVESTMENT_RAW) { "amount must be positive and below the minimum" }

            // Serialised up front so the signature is known even though confirmation will fail.
            val transaction = client.serialiseTransaction(
                { it.createTransaction(proposalInstructions(investor, usdcAmountRaw, proposalId)) },
                investor,
            )
            // Skip preflight so the doomed transaction is still submitted and lands in a block as a failure.
            assertThatExceptionOfType(SolanaTransactionException::class.java).isThrownBy {
                client.asyncSendAndConfirm(transaction, skipPreflight = true).waitForConfirmation()
            }
            return transaction.signature
        }

        private fun proposalInstructions(investor: Signer, usdcAmountRaw: Long, proposalId: Long): List<Instruction> {
            val investorStablecoin = tokens.createTokenAccount(authority, stablecoinMint, investor.publicKey())
            tokens.mintTo(
                tokenAccount = investorStablecoin,
                tokenMint = stablecoinMint,
                mintAuthority = mintAuthority,
                amount = usdcAmountRaw,
            )

            val expiresAt = (System.currentTimeMillis() / 1_000L) + ATTESTATION_TTL_SECONDS
            val nonce = SolanaUtils.randomSigner().publicKey().toByteArray()
            val witness = AttestationWitness(expiresAt, nonce)
            val message = buildInvestmentAttestationMessage(
                vault = vaultPda,
                investor = investor.publicKey(),
                amount = usdcAmountRaw,
                requestId = proposalId,
                witness = witness,
            )

            return listOf(
                createEd25519Instruction(complianceAuthority, message),
                vaultProgram.createInvestmentProposal().instruction(
                    CreateProposalParams(usdcAmountRaw, proposalId, witness),
                    vaultPda,
                    investor.publicKey(),
                    investor.publicKey(),
                    investorStablecoin,
                    usdcAta,
                    stablecoinMint,
                    vtokenMint,
                ),
            )
        }
    }

    private enum class AttestationAction(val wireValue: Int) {
        INVESTMENT(0),
    }

    companion object {
        private val COMPLIANCE_DOMAIN = "CORDA_COMPLIANCE_ATTESTATION_V1".toByteArray(US_ASCII)
        private const val USDC_DECIMALS = 6
        private const val MIN_INVESTMENT_RAW = 1_000_000L
        private const val BELOW_MINIMUM_USDC_RAW = 500_000L
        private const val PRICE_TOLERANCE_BPS: Short = 1_000
        private const val DEFAULT_DEPOSIT_USDC_RAW = 25_000_000L
        private const val ATTESTATION_TTL_SECONDS = 300L
        private const val PUBLIC_KEY_LENGTH = 32
        private const val ED25519_SIGNATURE_LENGTH = 64
        private const val ED25519_DATA_START = 16
        private const val U16_MAX = 0xFFFF
    }
}
