import { describe, expect, it } from 'vitest';
import * as anchor from '@anchor-lang/core';
import { TOKEN_PROGRAM_ID, createAccount, createMint, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, LAMPORTS_PER_SOL } from '@solana/web3.js';
import BN from 'bn.js';

import { initializeTokenOracle, ensureProtocolConfig } from './setup';

import type { Vault } from '../../target/types/vault';
import vaultIdl from '../../target/idl/vault.json';
import { programFromIdl, providerFromEnv } from '../helpers/anchorProgram';
import { createLocalComplianceAttestation, COMPLIANCE_ATTESTATION_ACTION } from './setup';

const VAULT_PROGRAM_ID = new PublicKey(vaultIdl.address);
const VAULT_WHITELIST_ENTRY_SEED = Buffer.from('vault_whitelist_entry');

function proposalPda(programId: PublicKey, vault: PublicKey, investor: PublicKey, proposalId: BN): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from('investment_proposal'), vault.toBuffer(), investor.toBuffer(), proposalId.toArrayLike(Buffer, 'le', 8)],
    programId
  );
  return pda;
}

describe('vault: standalone settlement', () => {
  it('creates a standalone vault, proposes a large investment, and settles it', async () => {
    const provider = providerFromEnv();
    const program = programFromIdl(vaultIdl as Vault, provider);
    const connection = provider.connection;
    // The deploy payer bootstraps everything (mints, oracles, the protocol
    // config's init_authority) but does not stay in charge of the vault: it hands
    // `vault.authority` to a dedicated key, as a deployment hands it to rbac.
    const deployer = (provider.wallet as anchor.Wallet).payer;
    const vaultAuthority = Keypair.generate();
    const compliance = Keypair.generate();

    const investor = Keypair.generate();

    {
      const sig = await connection.requestAirdrop(investor.publicKey, 5 * LAMPORTS_PER_SOL);
      const latest = await connection.getLatestBlockhash();
      await connection.confirmTransaction({ signature: sig, ...latest });
    }

    const DECIMALS = 6;
    const MIN_INVESTMENT = new BN(1_000_000); // 1 stablecoin

    // ----------------------------------------------------------------
    // Create mints
    // ----------------------------------------------------------------

    const stablecoinMint = await createMint(connection, deployer, deployer.publicKey, null, DECIMALS, undefined, undefined, TOKEN_PROGRAM_ID);

    // Derive vault PDA (needed before creating vtoken mint)
    const vaultId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
    const [vaultPda] = PublicKey.findProgramAddressSync([Buffer.from('vault'), vaultId.toArrayLike(Buffer, 'le', 8)], program.programId);

    // Create vToken mint with vault PDA as authority
    const vtokenMint = await createMint(connection, deployer, vaultPda, vaultPda, DECIMALS, undefined, undefined, TOKEN_PROGRAM_ID);

    // ----------------------------------------------------------------
    // Create token accounts
    // ----------------------------------------------------------------

    const stablecoinVault = await createAccount(connection, deployer, stablecoinMint, vaultPda, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);

    const vtokenVault = await createAccount(connection, deployer, vtokenMint, vaultPda, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);

    const feeRecipient = await createAccount(connection, deployer, stablecoinMint, deployer.publicKey, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);

    const investorStablecoin = await createAccount(connection, deployer, stablecoinMint, investor.publicKey, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);

    const investorVtoken = await createAccount(connection, deployer, vtokenMint, investor.publicKey, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);

    // ----------------------------------------------------------------
    // Initialize price oracle
    // ----------------------------------------------------------------

    let { oracleProgram, oraclePda: vtokenOraclePda, tokenFeedPda: vtokenFeedPda } = await initializeTokenOracle({ provider, admin: deployer });
    let { oracleProgram: _, oraclePda: stablecoinOraclePda, tokenFeedPda: stablecoinFeedPda } = await initializeTokenOracle({ provider, admin: deployer });

    // ----------------------------------------------------------------
    // Initialize vault
    // ----------------------------------------------------------------

    // `deployer` is also the program upgrade authority, so it is the
    // init_authority the bootstrapped protocol config pins.
    const configPda = await ensureProtocolConfig(program, deployer);

    await program.methods
      .initializeVault({
        vaultId: vaultId,
        complianceAuthority: compliance.publicKey,
        minInvestment: MIN_INVESTMENT,
        entryFeeBps: 200,
        exitFeeBps: 200,
        priceToleranceBps: 1_000,
        vtokenOracleWrapperConfig: vtokenOraclePda,
        vtokenFeed: vtokenFeedPda,
        stablecoinOracleWrapperConfig: stablecoinOraclePda,
        stablecoinFeed: stablecoinFeedPda,
      })
      .accountsPartial({
        vault: vaultPda,
        payer: deployer.publicKey,
        authority: deployer.publicKey,
        config: configPda,
        stablecoinMint,
        vtokenMint,
        stablecoinVault,
        vtokenVault,
        feeRecipient,
        offrampDestination: feeRecipient,
        vtokenOracleConfig: vtokenOraclePda,
        stablecoinOracleConfig: stablecoinOraclePda,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    // Create the vault's fee-escrow PDA (required before any deposit).
    await program.methods
      .initializeFeeEscrow()
      .accountsPartial({
        vault: vaultPda,
        payer: deployer.publicKey,
        stablecoinMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    // Hand the vault over, then open it — initializeVault creates it paused and
    // this test deposits into it. Both in one transaction: `vaultAuthority` signs
    // the handover anyway, and the resume that follows is its first act as the
    // vault's authority.
    const openVaultIx = await program.methods
      .resume({ deposits: true, redemptions: true })
      .accountsPartial({ vault: vaultPda, authority: vaultAuthority.publicKey })
      .instruction();

    await program.methods
      .setAuthority()
      .accountsPartial({
        vault: vaultPda,
        authority: deployer.publicKey,
        newAuthority: vaultAuthority.publicKey,
      })
      .postInstructions([openVaultIx])
      .signers([vaultAuthority])
      .rpc();

    // Verify vault was created correctly
    const vault = await program.account.vault.fetch(vaultPda);
    expect(vault.authority.toBase58()).toBe(vaultAuthority.publicKey.toBase58());
    expect(vault.stablecoinMint.toBase58()).toBe(stablecoinMint.toBase58());
    expect(vault.vtokenMint.toBase58()).toBe(vtokenMint.toBase58());
    expect(vault.stablecoinVault.toBase58()).toBe(stablecoinVault.toBase58());
    expect(vault.vtokenVault.toBase58()).toBe(vtokenVault.toBase58());

    // ----------------------------------------------------------------
    // Add investor to whitelist
    // ----------------------------------------------------------------

    const [whitelistEntry] = PublicKey.findProgramAddressSync(
      [VAULT_WHITELIST_ENTRY_SEED, vtokenMint.toBuffer(), investor.publicKey.toBuffer()],
      VAULT_PROGRAM_ID
    );

    await program.methods
      .addToVtokenWhitelist(investor.publicKey)
      .accountsPartial({
        vault: vaultPda,
        authority: vaultAuthority.publicKey,
        vtokenMint,
        whitelistEntry,
        systemProgram: SystemProgram.programId,
      })
      .signers([vaultAuthority])
      .rpc();

    // ----------------------------------------------------------------
    // Create a large investment proposal
    // ----------------------------------------------------------------

    const proposalId = new BN(1);
    const proposal = proposalPda(program.programId, vaultPda, investor.publicKey, proposalId);

    const stablecoinAmount = new BN(200_000_000); // 200 stablecoin, above threshold
    await mintTo(connection, deployer, stablecoinMint, investorStablecoin, deployer, stablecoinAmount.toNumber(), undefined, undefined, TOKEN_PROGRAM_ID);

    const investorStablecoinBefore = await getAccount(connection, investorStablecoin, undefined, TOKEN_PROGRAM_ID);
    const vaultStablecoinBefore = await getAccount(connection, stablecoinVault, undefined, TOKEN_PROGRAM_ID);
    const vaultStateBefore = await program.account.vault.fetch(vaultPda);

    const { attestationWitness, preInstruction } = createLocalComplianceAttestation({
      signerKeypair: compliance,
      programId: program.programId,
      vault: vaultPda,
      investor: investor.publicKey,
      action: COMPLIANCE_ATTESTATION_ACTION.INVESTMENT,
      amount: stablecoinAmount,
      requestId: proposalId,
    });

    await program.methods
      .createInvestmentProposal({
        stablecoinAmount,
        proposalId,
        attestationWitness,
      })
      .accountsPartial({
        vault: vaultPda,
        proposal,
        payer: investor.publicKey,
        investor: investor.publicKey,
        investorStablecoin,
        stablecoinVault,
        stablecoinMint,
        vtokenMint,
        whitelistEntry,
        instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .preInstructions([preInstruction])
      .remainingAccounts(
        [oracleProgram.programId, vtokenOraclePda, vtokenFeedPda, stablecoinOraclePda, stablecoinFeedPda].map((k) => ({
          pubkey: k,
          isSigner: false,
          isWritable: false,
        }))
      )
      .signers([investor])
      .rpc();

    // Verify stablecoin transferred to vault
    const investorStablecoinAfterProposal = await getAccount(connection, investorStablecoin, undefined, TOKEN_PROGRAM_ID);
    const vaultStablecoinAfterProposal = await getAccount(connection, stablecoinVault, undefined, TOKEN_PROGRAM_ID);
    expect(Number(investorStablecoinAfterProposal.amount)).toBe(Number(investorStablecoinBefore.amount) - stablecoinAmount.toNumber());
    // The vault receives the net principal; the 2% entry fee is escrowed.
    expect(Number(vaultStablecoinAfterProposal.amount)).toBe(Number(vaultStablecoinBefore.amount) + Math.floor(stablecoinAmount.toNumber() * 0.98));

    // Verify pending_deposit_stablecoin increased
    const vaultStateAfterProposal = await program.account.vault.fetch(vaultPda);
    expect(vaultStateAfterProposal.pendingDepositStablecoin.toNumber()).toBe(
      vaultStateBefore.pendingDepositStablecoin.toNumber() + stablecoinAmount.toNumber()
    );

    // Verify proposal status is pending
    const proposalState = await program.account.investmentProposal.fetch(proposal);
    expect(proposalState.status).toEqual({ pending: {} });
    expect(proposalState.stablecoinAmount.toNumber()).toBe(stablecoinAmount.toNumber());

    // ----------------------------------------------------------------
    // Settle the investment
    // ----------------------------------------------------------------

    // Oracle is seeded at $1 (1_000_000), entry fee 200bps:
    // investor_vtokens = stablecoinAmount * 0.98 * 1e6 / 1e6 = stablecoinAmount * 0.98
    const investorVtokensInput = stablecoinAmount.muln(98).divn(100);

    await program.methods
      .settleInvestment(investorVtokensInput)
      .accountsPartial({
        vault: vaultPda,
        proposal,
        authority: vaultAuthority.publicKey,
        investor: investor.publicKey,
        investorVtoken,
        stablecoinVault,
        stablecoinMint,
        vtokenMint,
        feeRecipient,
        tokenProgram: TOKEN_PROGRAM_ID,
        depositSnapshot: null,
      })
      .remainingAccounts(
        [oracleProgram.programId, vtokenOraclePda, vtokenFeedPda, stablecoinOraclePda, stablecoinFeedPda].map((k) => ({
          pubkey: k,
          isSigner: false,
          isWritable: false,
        }))
      )
      .signers([vaultAuthority])
      .rpc();

    // Verify proposal status is settled
    const proposalAfterSettle = await program.account.investmentProposal.fetch(proposal);
    expect(proposalAfterSettle.status).toEqual({ settled: {} });

    // Verify vTokens minted to investor
    const investorVtokenAfter = await getAccount(connection, investorVtoken, undefined, TOKEN_PROGRAM_ID);
    const vtokenMinted = Number(investorVtokenAfter.amount);
    // At initial NAV per share of 1.0, vtoken amount should equal stablecoin minus entry fee (2%)
    const expectedMin = Math.floor(stablecoinAmount.toNumber() * 0.98);
    expect(vtokenMinted).toBeGreaterThanOrEqual(expectedMin);
    expect(vtokenMinted).toBeLessThanOrEqual(stablecoinAmount.toNumber());

    // Verify pending_deposit_stablecoin decreased
    const vaultStateAfterSettle = await program.account.vault.fetch(vaultPda);
    expect(vaultStateAfterSettle.pendingDepositStablecoin.toNumber()).toBe(
      vaultStateAfterProposal.pendingDepositStablecoin.toNumber() - stablecoinAmount.toNumber()
    );
  });
});
