#!/usr/bin/env -S npx tsx
/* eslint-disable no-console */

/**
 * Seed the local chain with a backend-signable vault and pending subscription
 * requests. By default this preserves the original two-request fixture; set
 * SUBSCRIPTION_COUNT and SUBSCRIPTION_START_ID to create a larger queue.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import * as anchor from '@anchor-lang/core';
import { BN } from '@anchor-lang/core';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getMint,
  mintTo,
  TOKEN_PROGRAM_ID,
} from '../../tests/helpers/token-shim';
import { Keypair, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';

import { COMPLIANCE_ATTESTATION_ACTION, createLocalComplianceAttestation } from '../../tests/helpers/complianceAttestation.js';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const vaultIdl: any = require('../../target/idl/vault.json');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const rbacIdl: any = require('../../target/idl/rbac.json');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const oracleIdl: any = require('../../target/idl/oracle_wrapper.json');

const RPC_URL = process.env.RPC_URL ?? 'http://127.0.0.1:8899';
const VAULT_ID = new BN(process.env.VAULT_ID ?? '42');
const PAYER_PATH = process.env.PAYER_KEYPAIR_PATH ?? '.keys/payer.json';
const ALICE_PATH = process.env.ALICE_KEYPAIR_PATH ?? '.keys/alice.json';
const BOB_PATH = process.env.BOB_KEYPAIR_PATH ?? '.keys/bob.json';
const STABLECOIN_DECIMALS = 6;
const PRICE_PRECISION = 1_000_000;
const ENTRY_FEE_BPS = 200;
const ALICE_PROPOSAL_ID = Number(process.env.ALICE_PROPOSAL_ID ?? '9001');
const BOB_PROPOSAL_ID = Number(process.env.BOB_PROPOSAL_ID ?? '9002');
const SUBSCRIPTION_COUNT = Math.max(1, Number(process.env.SUBSCRIPTION_COUNT ?? '2'));
const SUBSCRIPTION_START_ID = Number(process.env.SUBSCRIPTION_START_ID ?? String(Math.min(ALICE_PROPOSAL_ID, BOB_PROPOSAL_ID)));

const vaultProgramId = new PublicKey(process.env.VAULT_PROGRAM_ID ?? vaultIdl.address);
const rbacProgramId = new PublicKey(process.env.RBAC_PROGRAM_ID ?? rbacIdl.address);
const oracleProgramId = new PublicKey(process.env.ORACLE_WRAPPER_PROGRAM_ID ?? oracleIdl.address);

const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');

function readKeypair(file: string): Keypair {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) throw new Error(`missing keypair: ${resolved}`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(resolved, 'utf8'))));
}

function pda(seeds: Buffer[], programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

function vaultPda(): PublicKey {
  return pda([Buffer.from('vault'), VAULT_ID.toArrayLike(Buffer, 'le', 8)], vaultProgramId);
}

function oraclePdas(id: number): { config: PublicKey; feed: PublicKey } {
  const idBytes = new BN(id).toArrayLike(Buffer, 'le', 8);
  return {
    config: pda([Buffer.from('oracle_wrapper'), idBytes], oracleProgramId),
    feed: pda([Buffer.from('price'), idBytes], oracleProgramId),
  };
}

function whitelistPda(vtokenMint: PublicKey, owner: PublicKey): PublicKey {
  return pda([Buffer.from('vault_whitelist_entry'), vtokenMint.toBuffer(), owner.toBuffer()], vaultProgramId);
}

function investmentProposalPda(vault: PublicKey, investor: PublicKey, proposalId: BN): PublicKey {
  return pda([Buffer.from('investment_proposal'), vault.toBuffer(), investor.toBuffer(), proposalId.toArrayLike(Buffer, 'le', 8)], vaultProgramId);
}

function rbacVaultAuthorityPda(vault: PublicKey): PublicKey {
  return pda([Buffer.from('vault_authority'), vault.toBuffer()], rbacProgramId);
}

function camelCase(value: string): string {
  return value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

async function ensureAtas(
  connection: anchor.web3.Connection,
  payer: Keypair,
  entries: Array<{ mint: PublicKey; owner: PublicKey; allowOwnerOffCurve?: boolean }>
): Promise<Map<string, PublicKey>> {
  const unique = new Map<string, PublicKey>();
  const instructions = [];
  for (const entry of entries) {
    const address = getAssociatedTokenAddressSync(entry.mint, entry.owner, entry.allowOwnerOffCurve ?? false, TOKEN_PROGRAM_ID);
    unique.set(`${entry.mint.toBase58()}:${entry.owner.toBase58()}`, address);
    instructions.push(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, address, entry.owner, entry.mint, TOKEN_PROGRAM_ID));
  }
  if (instructions.length > 0) {
    await sendAndConfirmTransaction(connection, new Transaction().add(...instructions), [payer], { commitment: 'confirmed' });
  }
  return unique;
}

async function ensureProtocolConfig(vaultProgram: any, payer: Keypair): Promise<PublicKey> {
  const config = pda([Buffer.from('protocol_config')], vaultProgramId);
  if (await vaultProgram.account.protocolConfig.fetchNullable(config)) return config;

  const programData = pda([vaultProgramId.toBuffer()], BPF_LOADER_UPGRADEABLE);
  await vaultProgram.methods
    .initializeProtocolConfig(payer.publicKey)
    .accountsPartial({
      config,
      payer: payer.publicKey,
      upgradeAuthority: payer.publicKey,
      program: vaultProgramId,
      programData,
      systemProgram: SystemProgram.programId,
    })
    .signers([payer])
    .rpc();
  return config;
}

async function ensureLocalOracle(oracleProgram: any, payer: Keypair, id: number): Promise<{ config: PublicKey; feed: PublicKey }> {
  const accounts = oraclePdas(id);
  if (!(await oracleProgram.account.oracleWrapperConfig.fetchNullable(accounts.config))) {
    await oracleProgram.methods
      .initializeLocalMode({
        oracleWrapperId: new BN(id),
        stalenessThresholdSeconds: 5_529_600,
      })
      .accountsPartial({
        oracleWrapper: accounts.config,
        payer: payer.publicKey,
        admin: payer.publicKey,
        priceFeed: accounts.feed,
        systemProgram: SystemProgram.programId,
      })
      .signers([payer])
      .rpc();
  }
  await oracleProgram.methods
    .updateTokenPrice(new BN(PRICE_PRECISION))
    .accountsPartial({
      oracleWrapper: accounts.config,
      admin: payer.publicKey,
      priceFeed: accounts.feed,
    })
    .signers([payer])
    .rpc();
  return accounts;
}

async function grantBackendSigner(connection: anchor.web3.Connection, rbacProgram: any, payer: Keypair, vault: PublicKey): Promise<void> {
  const authority = rbacVaultAuthorityPda(vault);
  const rbacNames = new Set<string>(rbacIdl.instructions.map((instruction: any) => instruction.name));
  const grants = vaultIdl.instructions
    .filter((instruction: any) => rbacNames.has(instruction.name))
    .map((instruction: any) => ({ name: instruction.name, discriminator: instruction.discriminator[0] }));
  const state = await rbacProgram.account.vaultAuthority.fetch(authority);
  const instructions = [];
  for (const grant of grants) {
    const current = state.permissions[grant.discriminator];
    if (current && new PublicKey(current).equals(payer.publicKey)) continue;
    const methodName = camelCase('set_vault_ix_permission');
    const instruction = await rbacProgram.methods[methodName](grant.discriminator, payer.publicKey)
      .accountsPartial({ vaultAuthority: authority, admin: payer.publicKey })
      .instruction();
    instructions.push(instruction);
  }

  for (let index = 0; index < instructions.length; index += 8) {
    await sendAndConfirmTransaction(connection, new Transaction().add(...instructions.slice(index, index + 8)), [payer], { commitment: 'confirmed' });
  }
  console.log(`RBAC grants: ${grants.length} proxied instructions -> ${payer.publicKey}`);
}

async function ensureVault(
  connection: anchor.web3.Connection,
  vaultProgram: any,
  rbacProgram: any,
  oracleProgram: any,
  payer: Keypair
): Promise<{ vault: PublicKey; stablecoinMint: PublicKey; vtokenMint: PublicKey; stablecoinVault: PublicKey; feeEscrow: PublicKey }> {
  const vault = vaultPda();
  const config = await ensureProtocolConfig(vaultProgram, payer);
  let state = await vaultProgram.account.vault.fetchNullable(vault);

  let stablecoinMint: PublicKey;
  let vtokenMint: PublicKey;
  let stablecoinVault: PublicKey;
  let vtokenVault: PublicKey;
  let feeRecipient: PublicKey;

  if (!state) {
    stablecoinMint = await createMint(connection, payer, payer.publicKey, null, STABLECOIN_DECIMALS, undefined, { commitment: 'confirmed' }, TOKEN_PROGRAM_ID);
    vtokenMint = await createMint(connection, payer, vault, vault, STABLECOIN_DECIMALS, undefined, { commitment: 'confirmed' }, TOKEN_PROGRAM_ID);
    const atas = await ensureAtas(connection, payer, [
      { mint: stablecoinMint, owner: vault, allowOwnerOffCurve: true },
      { mint: vtokenMint, owner: vault, allowOwnerOffCurve: true },
      { mint: stablecoinMint, owner: payer.publicKey },
    ]);
    stablecoinVault = atas.get(`${stablecoinMint.toBase58()}:${vault.toBase58()}`)!;
    vtokenVault = atas.get(`${vtokenMint.toBase58()}:${vault.toBase58()}`)!;
    feeRecipient = atas.get(`${stablecoinMint.toBase58()}:${payer.publicKey.toBase58()}`)!;
    const vtokenOracle = await ensureLocalOracle(oracleProgram, payer, 4201);
    const stablecoinOracle = await ensureLocalOracle(oracleProgram, payer, 4202);

    await vaultProgram.methods
      .initializeVault({
        vaultId: VAULT_ID,
        complianceAuthority: payer.publicKey,
        minInvestment: new BN(PRICE_PRECISION),
        entryFeeBps: ENTRY_FEE_BPS,
        exitFeeBps: ENTRY_FEE_BPS,
        priceToleranceBps: 1_000,
        vtokenOracleWrapperConfig: vtokenOracle.config,
        vtokenFeed: vtokenOracle.feed,
        stablecoinOracleWrapperConfig: stablecoinOracle.config,
        stablecoinFeed: stablecoinOracle.feed,
      })
      .accountsPartial({
        vault,
        payer: payer.publicKey,
        authority: payer.publicKey,
        config,
        stablecoinMint,
        vtokenMint,
        stablecoinVault,
        vtokenVault,
        feeRecipient,
        offrampDestination: feeRecipient,
        vtokenOracleConfig: vtokenOracle.config,
        stablecoinOracleConfig: stablecoinOracle.config,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([payer])
      .rpc();
    console.log(`Created vault ${vault} with stablecoin ${stablecoinMint} and EPIC ${vtokenMint}`);
  } else {
    stablecoinMint = state.stablecoinMint;
    vtokenMint = state.vtokenMint;
    stablecoinVault = state.stablecoinVault;
    feeRecipient = state.feeRecipient;
    console.log(`Using existing vault ${vault} with stablecoin ${stablecoinMint} and EPIC ${vtokenMint}`);
  }

  state = await vaultProgram.account.vault.fetch(vault);
  stablecoinMint = state.stablecoinMint;
  vtokenMint = state.vtokenMint;
  stablecoinVault = state.stablecoinVault;
  const vtokenVaultAddress = state.vtokenVault;
  feeRecipient = state.feeRecipient;
  const feeEscrow = pda([Buffer.from('fee_escrow'), vault.toBuffer()], vaultProgramId);
  if (!(await connection.getAccountInfo(feeEscrow))) {
    await vaultProgram.methods
      .initializeFeeEscrow()
      .accountsPartial({
        vault,
        payer: payer.publicKey,
        stablecoinMint,
        feeEscrow,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([payer])
      .rpc();
  }

  const authority = rbacVaultAuthorityPda(vault);
  if (!(await connection.getAccountInfo(authority))) {
    await rbacProgram.methods
      .bindVault(0)
      .accountsPartial({
        vaultAuthority: authority,
        payer: payer.publicKey,
        vault,
        bootstrapAuthority: payer.publicKey,
        admin: payer.publicKey,
        vaultProgram: vaultProgramId,
        systemProgram: SystemProgram.programId,
      })
      .signers([payer])
      .rpc();
  }
  await grantBackendSigner(connection, rbacProgram, payer, vault);

  state = await vaultProgram.account.vault.fetch(vault);
  if (state.depositsPaused || state.redemptionsPaused) {
    await rbacProgram.methods
      .resume({ deposits: Boolean(state.depositsPaused), redemptions: Boolean(state.redemptionsPaused) }, new BN(Math.floor(Date.now() / 1000) + 300))
      .accountsPartial({
        vaultAuthority: authority,
        vault,
        signer: payer.publicKey,
        vaultProgram: vaultProgramId,
      })
      .signers([payer])
      .rpc();
  }

  return { vault, stablecoinMint, vtokenMint, stablecoinVault, feeEscrow };
}

async function ensureWhitelisted(rbacProgram: any, payer: Keypair, vault: PublicKey, vtokenMint: PublicKey, owner: PublicKey): Promise<void> {
  const entry = whitelistPda(vtokenMint, owner);
  const connection = rbacProgram.provider.connection;
  if (await connection.getAccountInfo(entry)) return;
  await rbacProgram.methods
    .addToVtokenWhitelist(owner, new BN(Math.floor(Date.now() / 1000) + 300))
    .accountsPartial({
      vaultAuthority: rbacVaultAuthorityPda(vault),
      vault,
      signer: payer.publicKey,
      vaultProgram: vaultProgramId,
      payer: payer.publicKey,
      vtokenMint,
      whitelistEntry: entry,
      systemProgram: SystemProgram.programId,
    })
    .signers([payer])
    .rpc();
}

async function ensureProposal(
  connection: anchor.web3.Connection,
  vaultProgram: any,
  payer: Keypair,
  vault: PublicKey,
  stablecoinMint: PublicKey,
  vtokenMint: PublicKey,
  stablecoinVault: PublicKey,
  feeEscrow: PublicKey,
  investor: Keypair,
  proposalId: number,
  amountAtomic: number
): Promise<PublicKey> {
  const proposalIdBn = new BN(proposalId);
  const proposal = investmentProposalPda(vault, investor.publicKey, proposalIdBn);
  if (await vaultProgram.account.investmentProposal.fetchNullable(proposal)) {
    return proposal;
  }

  const investorStablecoin = getAssociatedTokenAddressSync(stablecoinMint, investor.publicKey);
  await ensureAtas(connection, payer, [{ mint: stablecoinMint, owner: investor.publicKey }]);
  await mintTo(connection, payer, stablecoinMint, investorStablecoin, payer, amountAtomic, [], { commitment: 'confirmed' }, TOKEN_PROGRAM_ID);

  const witness = createLocalComplianceAttestation({
    signerKeypair: payer,
    programId: vaultProgramId,
    vault,
    investor: investor.publicKey,
    action: COMPLIANCE_ATTESTATION_ACTION.INVESTMENT,
    amount: amountAtomic,
    requestId: proposalId,
  });
  const investorVtoken = getAssociatedTokenAddressSync(vtokenMint, investor.publicKey);
  await ensureAtas(connection, payer, [{ mint: vtokenMint, owner: investor.publicKey }]);

  await vaultProgram.methods
    .createInvestmentProposal({
      stablecoinAmount: new BN(amountAtomic),
      proposalId: proposalIdBn,
      attestationWitness: witness.attestationWitness,
    })
    .accountsPartial({
      vault,
      proposal,
      payer: payer.publicKey,
      investor: investor.publicKey,
      investorStablecoin,
      stablecoinVault,
      feeEscrow,
      stablecoinMint,
      vtokenMint,
      whitelistEntry: whitelistPda(vtokenMint, investor.publicKey),
      instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .preInstructions([witness.preInstruction])
    .signers([payer, investor])
    .rpc();

  console.log(`Created pending subscription ${proposal} for ${investor.publicKey} (${amountAtomic / PRICE_PRECISION})`);
  return proposal;
}

async function main(): Promise<void> {
  const payer = readKeypair(PAYER_PATH);
  const alice = readKeypair(ALICE_PATH);
  const bob = readKeypair(BOB_PATH);
  const connection = new anchor.web3.Connection(RPC_URL, {
    commitment: 'confirmed',
    confirmTransactionInitialTimeout: 60_000,
  });
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(payer), {
    commitment: 'confirmed',
    preflightCommitment: 'confirmed',
  });
  const vaultProgram = new anchor.Program({ ...vaultIdl, address: vaultProgramId.toBase58() }, provider) as any;
  const rbacProgram = new anchor.Program({ ...rbacIdl, address: rbacProgramId.toBase58() }, provider) as any;
  const oracleProgram = new anchor.Program({ ...oracleIdl, address: oracleProgramId.toBase58() }, provider) as any;

  const setup = await ensureVault(connection, vaultProgram, rbacProgram, oracleProgram, payer);
  await ensureWhitelisted(rbacProgram, payer, setup.vault, setup.vtokenMint, alice.publicKey);
  await ensureWhitelisted(rbacProgram, payer, setup.vault, setup.vtokenMint, bob.publicKey);

  const investors = [alice, bob];
  for (let index = 0; index < SUBSCRIPTION_COUNT; index += 1) {
    const investor = investors[index % investors.length];
    const proposalId = index === 0 ? ALICE_PROPOSAL_ID : index === 1 ? BOB_PROPOSAL_ID : SUBSCRIPTION_START_ID + index;
    const amountUsdc = index % 2 === 0 ? 1000 : 1500;
    await ensureProposal(
      connection,
      vaultProgram,
      payer,
      setup.vault,
      setup.stablecoinMint,
      setup.vtokenMint,
      setup.stablecoinVault,
      setup.feeEscrow,
      investor,
      proposalId,
      amountUsdc * PRICE_PRECISION
    );
  }

  const vaultState = await vaultProgram.account.vault.fetch(setup.vault);
  const payerBalance = await connection.getBalance(payer.publicKey);
  const aliceBalance = await getAccount(connection, getAssociatedTokenAddressSync(setup.stablecoinMint, alice.publicKey));
  const bobBalance = await getAccount(connection, getAssociatedTokenAddressSync(setup.stablecoinMint, bob.publicKey));
  const mint = await getMint(connection, setup.stablecoinMint);
  console.log(
    JSON.stringify(
      {
        rpc: RPC_URL,
        vaultId: VAULT_ID.toString(),
        vault: setup.vault.toBase58(),
        stablecoinMint: setup.stablecoinMint.toBase58(),
        epicMint: setup.vtokenMint.toBase58(),
        depositsPaused: vaultState.depositsPaused,
        payer: payer.publicKey.toBase58(),
        payerSol: payerBalance / 1_000_000_000,
        stablecoinMintAuthority: mint.mintAuthority?.toBase58() ?? null,
        alice: { address: alice.publicKey.toBase58(), balanceAtomic: aliceBalance.amount.toString() },
        bob: { address: bob.publicKey.toBase58(), balanceAtomic: bobBalance.amount.toString() },
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
