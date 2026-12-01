package com.r3.protocol.indexer.support

import com.r3.corda.lib.solana.core.AccountManagement
import com.r3.corda.lib.solana.core.FileSigner
import com.r3.corda.lib.solana.testing.SolanaTestValidator
import com.r3.corda.lib.solana.testing.SolanaTestValidatorExtension
import com.r3.protocol.indexer.idl.vault.Vault
import org.junit.jupiter.api.extension.AfterAllCallback
import org.junit.jupiter.api.extension.BeforeAllCallback
import org.junit.jupiter.api.extension.ExtensionContext
import org.junit.jupiter.api.extension.ParameterContext
import org.junit.jupiter.api.extension.ParameterResolver
import software.sava.core.accounts.PublicKey
import software.sava.core.accounts.Signer
import software.sava.core.tx.Instruction
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.Path

/**
 * Single `@RegisterExtension` that starts a test validator, deploys the vault program, bootstraps the protocol config,
 * and resolves [VaultFixture] — plus the underlying [SolanaTestValidator] and [SolanaClient] — as test parameters.
 *
 * The vault program is deployed *upgradeably* at runtime (rather than loaded non-upgradeably at genesis via
 * `--bpf-program`) so that a program upgrade authority exists: `initialize_protocol_config` — which gates
 * `initialize_vault` behind a pinned `init_authority` — may only be called by that upgrade authority. The config is
 * bootstrapped once here with a shared [initAuthority] that every vault the fixture makes uses as its authority.
 */
class VaultExtension : ParameterResolver, BeforeAllCallback, AfterAllCallback {
    private val testValidatorExtension = SolanaTestValidatorExtension
        .builder()
        .waitForReadiness(false)
        .configureValidator(InactiveSolanaFeatures::deactivateOn)
        .build()

    private val vaultProgram = Vault()

    private lateinit var initAuthority: Signer

    override fun beforeAll(context: ExtensionContext) {
        testValidatorExtension.beforeAll(context)
        val validator = testValidatorExtension.getValidator(context).waitForReadiness()
        initAuthority = deployVaultAndBootstrapConfig(validator)
    }

    override fun afterAll(context: ExtensionContext) = testValidatorExtension.afterAll(context)

    override fun supportsParameter(parameterContext: ParameterContext, extensionContext: ExtensionContext): Boolean {
        return parameterContext.parameter.type == VaultFixture::class.java ||
            testValidatorExtension.supportsParameter(parameterContext, extensionContext)
    }

    override fun resolveParameter(parameterContext: ParameterContext, extensionContext: ExtensionContext): Any {
        if (parameterContext.parameter.type == VaultFixture::class.java) {
            return VaultFixture(testValidatorExtension.getValidator(extensionContext).client(), initAuthority)
        }
        return testValidatorExtension.resolveParameter(parameterContext, extensionContext)
    }

    /**
     * Deploys the vault program upgradeably (upgrade authority = a fresh deployer keypair), then calls
     * `initialize_protocol_config` with that deployer as the signer, pinning a freshly funded [initAuthority] that is
     * returned for the fixture to reuse across every vault.
     */
    private fun deployVaultAndBootstrapConfig(validator: SolanaTestValidator): Signer {
        val client = validator.client()
        val accounts = AccountManagement(client)

        val deployer = FileSigner.random(Files.createTempDirectory("vault-deployer"))
        accounts.airdropSol(deployer.publicKey(), FUNDING_SOL)

        val vaultSo = Path(System.getProperty("test.vault.so"))
        val vaultProgramKeypair = vaultSo.resolveSibling("vault-keypair.json")
        deployUpgradeable(validator.rpcUrl().toString(), vaultSo, vaultProgramKeypair, deployer.file)

        val oracleWrapperSo = Path(System.getProperty("test.oracle_wrapper.so"))
        val oracleWrapperKeypair =
            oracleWrapperSo.resolveSibling("vault-keypair.json").resolveSibling("oracle_wrapper-keypair.json")
        deployUpgradeable(validator.rpcUrl().toString(), oracleWrapperSo, oracleWrapperKeypair, deployer.file)

        val initAuthority = accounts.fundNewAccount(FUNDING_SOL)
        val bootstrapInstruction =
            initializeProtocolConfigInstruction(
                payer = deployer.publicKey(),
                initAuthority = initAuthority.publicKey(),
                upgradeAuthority = deployer.publicKey(),
            )
        client.sendAndConfirm({ it.createTransaction(listOf(bootstrapInstruction)) }, deployer)
        return initAuthority
    }

    /** Builds the `initialize_protocol_config` instruction via the generated client (deployer = upgrade authority). */
    private fun initializeProtocolConfigInstruction(
        payer: PublicKey,
        initAuthority: PublicKey,
        upgradeAuthority: PublicKey,
    ): Instruction {
        val programData = PublicKey
            .findProgramAddress(listOf(vaultProgram.programId().toByteArray()), BPF_LOADER_UPGRADEABLE)
            .publicKey()
        return vaultProgram.initializeProtocolConfig().instruction(initAuthority, payer, upgradeAuthority, programData)
    }

    private fun deployUpgradeable(
        rpcUrl: String,
        programSo: Path,
        programKeypair: Path,
        deployerKeypair: Path,
    ) {
        runCommand(
            listOf(
                "solana", "program", "deploy", programSo.toString(),
                "--url", rpcUrl,
                "--keypair", deployerKeypair.toString(),
                "--program-id", programKeypair.toString(),
                "--commitment", "confirmed",
            ),
        )
    }

    private fun runCommand(command: List<String>) {
        val process = ProcessBuilder(command).redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().readText()
        val exitCode = process.waitFor()
        check(exitCode == 0) { "Command failed ($exitCode): ${command.joinToString(" ")}\n$output" }
    }

    companion object {
        /**
         * Vault-program transactions this extension lands before any test runs: the upgradeable program deploy and
         * `initialize_protocol_config`. Both reference the vault program id, so backfill (which starts from the
         * program's deploy slot) ingests them — count-sensitive ingestion tests must account for them.
         */
        const val BOOTSTRAP_VAULT_TRANSACTIONS = 2

        private const val FUNDING_SOL = 100L
        private val BPF_LOADER_UPGRADEABLE =
            PublicKey.fromBase58Encoded("BPFLoaderUpgradeab1e11111111111111111111111")
    }
}
