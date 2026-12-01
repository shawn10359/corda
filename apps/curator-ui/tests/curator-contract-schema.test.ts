import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { address, isSignerRole, isWritableRole } from '@solana/kit';
import { getInitializeAccount2Instruction } from '@solana-program/token';
import { decodePriceFeed, decodeVaultAccount, decodeVaultAuthority } from '../src/chain/contracts/accounts';
import { deriveCuratorVaultPda, deriveRbacVaultAuthorityPda, deriveWhitelistPda, getCuratorVaultAddress, ZERO_PUBKEY } from '../src/chain/contracts/addresses';
import { buildCuratorOperationSimulation } from '../src/chain/contracts/operationReview';
import { CURATOR_OPERATION_TEMPLATES } from '../src/chain/contracts/catalog';
import { getIdlInstruction } from '../src/chain/contracts/schema';
import { loadLiveRbacState } from '../src/chain/rbacState';
import { backendPrepareRequest, supportsCuratorOperation } from '../src/chain/transactionRequests';
import { describePreparedCuratorAction } from '../src/chain/transactionReview';
import { loadCuratorContractState, loadCuratorOraclePrice } from '../src/chain/contracts/vaultState';

const key = (seed: number) => new PublicKey(new Uint8Array(32).fill(seed));
const wallet = key(1).toBase58();
const vault = key(2).toBase58();
const proposal = key(3).toBase58();
const snapshot = key(4).toBase58();

// Bytes pinned independently of the decoder, following the Rust layout tests.
// Changing the IDL or client must still decode the same on-chain accounts.
function vaultBytes() {
  const data = Buffer.alloc(8 + 1152);
  data.set([211, 8, 232, 43, 2, 152, 117, 119]);
  data.writeBigUInt64LE(42n, 8);
  data.writeBigUInt64LE(123_456_789n, 8 + 32);
  data.writeUInt16LE(25, 8 + 232);
  data.writeUInt16LE(30, 8 + 234);
  data.writeUInt16LE(100, 8 + 236);
  data[8 + 253] = 1;
  data.set(new PublicKey(deriveRbacVaultAuthorityPda(vault)).toBytes(), 8 + 272);
  data.set(key(5).toBytes(), 8 + 368);
  data.set(key(6).toBytes(), 8 + 496);
  return data;
}

function authorityBytes() {
  const data = Buffer.alloc(8 + 2316);
  data.set([132, 34, 187, 202, 202, 195, 211, 53]);
  data.set(new PublicKey(vault).toBytes(), 8 + 8);
  data.set(key(7).toBytes(), 8 + 40);
  // Vault update_vault_config is slot 1; its RBAC proxy has discriminator 5.
  data.set(new PublicKey(wallet).toBytes(), 8 + 232 + 1 * 32);
  data.writeUInt32LE(3600, 8 + 2312);
  return data;
}

function priceFeedBytes(price: bigint) {
  const data = Buffer.alloc(25);
  data.set([189, 103, 252, 23, 152, 35, 243, 156]);
  data.writeBigUInt64LE(price, 8);
  data[16] = 6;
  data.writeBigInt64LE(1_700_000_000n, 17);
  return data;
}

function accountInfo(data: Buffer, owner = key(8)) {
  return { data, owner, lamports: 1, executable: false };
}

beforeEach(() => {
  vi.stubEnv('VITE_VAULT_PROGRAM_ID', key(8).toBase58());
  vi.stubEnv('VITE_RBAC_PROGRAM_ID', key(9).toBase58());
  vi.stubEnv('VITE_VAULT_ADDRESS', vault);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('configured addresses', () => {
  it('rejects an invalid program instead of deriving a PDA with the zero public key', () => {
    vi.stubEnv('VITE_VAULT_PROGRAM_ID', 'invalid-program');
    expect(() => deriveCuratorVaultPda()).toThrow();
  });

  it('rejects an invalid configured vault address', () => {
    vi.stubEnv('VITE_VAULT_ADDRESS', 'invalid-vault');
    expect(() => getCuratorVaultAddress()).toThrow();
  });

  it('rejects invalid whitelist owners and mints', () => {
    expect(() => deriveWhitelistPda('invalid-owner', key(5).toBase58())).toThrow();
    expect(() => deriveWhitelistPda(wallet, 'invalid-mint')).toThrow();
  });
});

describe('generated contract account decoding', () => {
  it('reads the zero-copy vault and authority including reserved padding', () => {
    const decoded = decodeVaultAccount('vault', vaultBytes());
    expect(decoded.vaultId.toString()).toBe('42');
    expect(decoded.minInvestment.toString()).toBe('123456789');
    expect(decoded.entryFeeBps).toBe(25);
    expect(decoded.offrampDestination.toBase58()).toBe(key(6).toBase58());
    const authority = decodeVaultAuthority(authorityBytes());
    expect(authority.vault.toBase58()).toBe(vault);
    expect(authority.permissions[1].toBase58()).toBe(wallet);
    expect(authority.expiryWindowSeconds).toBe(3600);
  });

  it('uses the generated instruction discriminator to select the live permission', async () => {
    const connection = new Connection('http://127.0.0.1:8899');
    const info = (data: Buffer) => ({ data, owner: key(8), lamports: 1, executable: false });
    vi.spyOn(connection, 'getAccountInfo').mockResolvedValueOnce(info(vaultBytes())).mockResolvedValueOnce(info(authorityBytes()));
    const review = buildCuratorOperationSimulation({ instructionName: 'update_vault_config' });
    const state = await loadLiveRbacState(connection, { ...review, discriminator: [255] });
    expect(state).toMatchObject({
      canReview: true,
      selectedVaultDiscriminator: 1,
      selectedProxyInstruction: 'update_vault_config',
      vault: { authorityIsRbac: true, depositsPaused: true, redemptionsPaused: false, minInvestment: '123456789' },
      vaultAuthority: { permission: wallet, permissionSet: true },
    });
  });

  it('decodes oracle prices and rejects a different account type', () => {
    const data = priceFeedBytes(1_250_000n);
    expect(decodePriceFeed(data).price.toString()).toBe('1250000');
    expect(() => decodeVaultAccount('vault', data)).toThrow('discriminator');
    expect(() => decodeVaultAccount('vault', vaultBytes().subarray(0, 32))).toThrow();
  });
});

describe('live vault configuration and prices', () => {
  beforeEach(() => {
    // Use the env deployment in this suite, without caching a backend config.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 }))
    );
    vi.spyOn(Connection.prototype, 'getAccountInfo').mockResolvedValue(accountInfo(vaultBytes()));
  });

  it('returns only a decoded account owned by the configured vault program', async () => {
    await expect(loadCuratorContractState()).resolves.toMatchObject({
      vaultAccountStatus: 'initialized',
      vaultConfig: { exists: true, source: 'program', vaultId: '42', minInvestment: '123456789' },
    });
  });

  it('raises an error when the vault does not exist', async () => {
    vi.mocked(Connection.prototype.getAccountInfo).mockResolvedValue(null);
    await expect(loadCuratorContractState()).rejects.toThrow(`Vault account ${vault} was not found`);
  });

  it('rejects vault bytes owned by a different program', async () => {
    vi.mocked(Connection.prototype.getAccountInfo).mockResolvedValue(accountInfo(vaultBytes(), key(10)));
    await expect(loadCuratorContractState()).rejects.toThrow('not owned by the configured vault program');
  });

  it.each(['wrong discriminator', 'truncated data'])('raises a decoding error for %s', async (invalid) => {
    const data = invalid === 'wrong discriminator' ? Buffer.alloc(1160) : vaultBytes().subarray(0, 32);
    vi.mocked(Connection.prototype.getAccountInfo).mockResolvedValue(accountInfo(data));
    await expect(loadCuratorContractState()).rejects.toThrow(`Unable to decode vault account ${vault}`);
  });

  it('propagates RPC failures even when previous vault state is available', async () => {
    const previous = await loadCuratorContractState();
    vi.mocked(Connection.prototype.getAccountInfo).mockRejectedValue(new Error('RPC unavailable'));
    await expect(loadCuratorContractState(previous)).rejects.toThrow('RPC unavailable');
  });

  it('raises a timeout error when RPC does not respond', async () => {
    vi.useFakeTimers();
    vi.mocked(Connection.prototype.getAccountInfo).mockImplementation(() => new Promise(() => {}));
    const result = expect(loadCuratorContractState()).rejects.toThrow('Timed out reading vault account');
    await vi.advanceTimersByTimeAsync(5_001);
    await result;
  });

  it('accepts a slow vault read on a fresh page load', async () => {
    vi.useFakeTimers();
    vi.mocked(Connection.prototype.getAccountInfo).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(accountInfo(vaultBytes())), 1_000))
    );
    const result = expect(loadCuratorContractState()).resolves.toMatchObject({ vaultAccountStatus: 'initialized' });
    await vi.advanceTimersByTimeAsync(1_001);
    await result;
  });

  it('reads both configured oracle feeds and uses the actual stablecoin price', async () => {
    const { vaultConfig } = await loadCuratorContractState();
    const getPrices = vi
      .spyOn(Connection.prototype, 'getMultipleAccountsInfo')
      .mockResolvedValue([accountInfo(priceFeedBytes(1_250_000n)), accountInfo(priceFeedBytes(800_000n))]);
    const price = await loadCuratorOraclePrice({
      ...vaultConfig!,
      vtokenPriceFeed: key(11).toBase58(),
      stablecoinPriceFeed: key(12).toBase58(),
    });
    expect(getPrices).toHaveBeenCalledWith([key(11), key(12)], 'confirmed');
    expect(price).toMatchObject({
      vtokenPriceRaw: '1250000',
      stablecoinPriceRaw: '800000',
      priceRaw: '1562500',
      vtokenPrice: 1.25,
      stablecoinPrice: 0.8,
      price: 1.5625,
    });
  });

  it.each(['', ZERO_PUBKEY])('leaves prices unavailable for an unconfigured stablecoin feed (%s)', async (stablecoinPriceFeed) => {
    const { vaultConfig } = await loadCuratorContractState();
    const getPrices = vi.spyOn(Connection.prototype, 'getMultipleAccountsInfo');
    await expect(
      loadCuratorOraclePrice({
        ...vaultConfig!,
        vtokenPriceFeed: key(11).toBase58(),
        stablecoinPriceFeed,
      })
    ).resolves.toBeNull();
    expect(getPrices).not.toHaveBeenCalled();
  });

  it.each(['missing', 'malformed', 'zero'])('leaves prices unavailable when the stablecoin oracle is %s', async (invalid) => {
    const { vaultConfig } = await loadCuratorContractState();
    const stablecoin = invalid === 'missing' ? null : accountInfo(invalid === 'malformed' ? Buffer.alloc(25) : priceFeedBytes(0n));
    vi.spyOn(Connection.prototype, 'getMultipleAccountsInfo').mockResolvedValue([accountInfo(priceFeedBytes(1_250_000n)), stablecoin]);
    await expect(
      loadCuratorOraclePrice({
        ...vaultConfig!,
        vtokenPriceFeed: key(11).toBase58(),
        stablecoinPriceFeed: key(12).toBase58(),
      })
    ).resolves.toBeNull();
  });

  it('uses live vault values in reviews while preserving explicit overrides and optional accounts', async () => {
    const { vaultConfig } = await loadCuratorContractState();
    const review = buildCuratorOperationSimulation({
      operation: 'update-vault-config',
      vaultConfig,
      argOverrides: { entry_fee_bps: '75' },
      accountOverrides: { fee_recipient: key(13).toBase58() },
    });
    expect(review.args).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'params.min_investment', value: '123456789' }),
        expect.objectContaining({ name: 'params.entry_fee_bps', value: '75', source: 'override' }),
        expect.objectContaining({ name: 'params.exit_fee_bps', value: '30' }),
      ])
    );
    expect(review.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'fee_recipient', address: key(13).toBase58(), source: 'override' }),
        expect.objectContaining({ name: 'offramp_destination', address: key(8).toBase58(), source: 'omitted optional account' }),
      ])
    );
    expect(JSON.parse(JSON.stringify(backendPrepareRequest(wallet, review).body))).toEqual({
      walletAddress: wallet,
      entryFeeBps: 75,
      feeRecipient: key(13).toBase58(),
    });
    const offRamp = buildCuratorOperationSimulation({ instructionName: 'transfer_to_tokenizer', vaultConfig });
    expect(offRamp.accounts).toContainEqual(
      expect.objectContaining({
        name: 'destination',
        address: key(6).toBase58(),
        source: 'vault state',
      })
    );
    expect(() => backendPrepareRequest(wallet, offRamp)).toThrow('proposal account is required');
  });
});

describe('curator backend requests', () => {
  const oracleOverrides = {
    'oracle_wrapper.oracle_wrapper_config': key(16).toBase58(),
    'oracle_wrapper.price_feed': key(17).toBase58(),
    'oracle_wrapper.asset_type': 'VToken',
  };

  it.each([
    ['VToken', 'vtoken'],
    ['StableCoin', 'stablecoin'],
  ])('submits the complete %s oracle update in one config request', (asset, apiAsset) => {
    const review = buildCuratorOperationSimulation({
      operation: 'update-vault-config',
      argOverrides: { ...oracleOverrides, 'oracle_wrapper.asset_type': asset },
      accountOverrides: { oracle_wrapper_config: key(16).toBase58() },
    });
    expect(review.args).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'params.oracle_wrapper.oracle_wrapper_config', value: key(16).toBase58(), source: 'override' }),
        expect.objectContaining({ name: 'params.oracle_wrapper.price_feed', value: key(17).toBase58(), source: 'override' }),
        expect.objectContaining({ name: 'params.oracle_wrapper.asset_type', value: asset, source: 'override' }),
      ])
    );
    expect(JSON.parse(JSON.stringify(backendPrepareRequest(wallet, review)))).toEqual({
      endpoint: 'proxy/update-vault-config',
      body: {
        walletAddress: wallet,
        oracleWrapper: { oracleWrapperConfig: key(16).toBase58(), priceFeed: key(17).toBase58(), assetType: apiAsset },
      },
    });
  });

  it.each(Object.keys(oracleOverrides))('rejects an oracle update missing %s', (missing) => {
    const review = buildCuratorOperationSimulation({
      operation: 'update-vault-config',
      argOverrides: Object.fromEntries(Object.entries(oracleOverrides).filter(([name]) => name !== missing)),
      accountOverrides: { oracle_wrapper_config: key(16).toBase58() },
    });
    expect(() => backendPrepareRequest(wallet, review)).toThrow('require a wrapper config, price feed, and asset together');
  });

  it('rejects an omitted or mismatched oracle wrapper account', () => {
    const input = { operation: 'update-vault-config', argOverrides: oracleOverrides };
    expect(() => backendPrepareRequest(wallet, buildCuratorOperationSimulation(input))).toThrow('require a wrapper config, price feed, and asset together');
    expect(() =>
      backendPrepareRequest(
        wallet,
        buildCuratorOperationSimulation({
          ...input,
          accountOverrides: { oracle_wrapper_config: key(18).toBase58() },
        })
      )
    ).toThrow('must match the new wrapper config');
  });

  it('rejects an unknown oracle asset', () => {
    const review = buildCuratorOperationSimulation({
      operation: 'update-vault-config',
      argOverrides: { ...oracleOverrides, 'oracle_wrapper.asset_type': 'unknown' },
      accountOverrides: { oracle_wrapper_config: key(16).toBase58() },
    });
    expect(() => backendPrepareRequest(wallet, review)).toThrow('Oracle asset must be VToken or StableCoin');
  });

  it.each([
    ['pause', true, false],
    ['pause', false, true],
    ['pause', true, true],
    ['resume', true, false],
    ['resume', false, true],
    ['resume', true, true],
  ] as const)('prepares %s with deposits=%s and redemptions=%s', (instructionName, deposits, redemptions) => {
    const review = buildCuratorOperationSimulation({
      instructionName,
      argOverrides: { deposits: String(deposits), redemptions: String(redemptions) },
    });
    expect(backendPrepareRequest(wallet, review)).toEqual({
      endpoint: `proxy/${instructionName}`,
      body: { walletAddress: wallet, deposits, redemptions },
    });
  });

  it.each([
    ['fee_recipient', 'feeRecipient'],
    ['offramp_destination', 'offrampDestination'],
  ])('submits %s as an optional account, not an invented argument', (accountName, apiName) => {
    const destination = key(15).toBase58();
    const review = buildCuratorOperationSimulation({
      operation: 'update-vault-config',
      accountOverrides: { [accountName]: destination },
    });
    expect(review.args.some((arg) => arg.name.includes(accountName))).toBe(false);
    expect(review.accounts.find((account) => account.name === accountName)).toMatchObject({ address: destination, source: 'override', optional: true });
    expect(JSON.parse(JSON.stringify(backendPrepareRequest(wallet, review).body))).toEqual({ walletAddress: wallet, [apiName]: destination });
  });

  it('keeps every operator action backed by a generated instruction and a backend route', () => {
    for (const action of CURATOR_OPERATION_TEMPLATES) {
      expect(getIdlInstruction(action.instructionName), action.id).toBeDefined();
      expect(supportsCuratorOperation(action.instructionName), action.id).toBe(true);
    }
  });
  it('preserves the special redemption endpoint names', () => {
    const review = buildCuratorOperationSimulation({
      instructionName: 'set_redemption_snapshot_totals',
      accountOverrides: { snapshot },
      argOverrides: { total_gross_stablecoin: '120000000' },
    });
    expect(backendPrepareRequest(wallet, review)).toEqual({
      endpoint: 'proxy/price-redemption-snapshot',
      body: { walletAddress: wallet, snapshotAddress: snapshot, totalGrossStablecoin: '120000000' },
    });
  });

  it('keeps selected proposals with the combined create-and-add request', () => {
    const review = buildCuratorOperationSimulation({
      operation: 'create-and-add-deposit-snapshot',
      snapshotId: '17',
      argOverrides: { proposal_addresses: `${proposal}, ${key(10).toBase58()}` },
    });
    expect(backendPrepareRequest(wallet, review)).toEqual({
      endpoint: 'proxy/create-deposit-snapshot',
      body: { walletAddress: wallet, snapshotId: '17', proposalAddresses: [proposal, key(10).toBase58()] },
    });
  });

  it('routes one off-ramp and multiple off-ramps with their corresponding payloads', () => {
    const review = buildCuratorOperationSimulation({
      instructionName: 'transfer_to_tokenizer',
      accountOverrides: { proposal },
    });
    expect(backendPrepareRequest(wallet, review)).toEqual({
      endpoint: 'proxy/transfer-to-tokenizer',
      body: { walletAddress: wallet, proposalAddress: proposal },
    });
    expect(backendPrepareRequest(wallet, { ...review, batchProposalAddresses: [proposal, snapshot] })).toEqual({
      endpoint: 'proxy/transfer-to-tokenizer-batch',
      body: { walletAddress: wallet, proposalAddresses: [proposal, snapshot] },
    });
  });

  it('requires an explicit snapshot ID instead of using a demo value', () => {
    const review = buildCuratorOperationSimulation({ instructionName: 'create_deposit_snapshot' });
    expect(() => backendPrepareRequest(wallet, review)).toThrow('snapshot_id is required');
    expect(review.programId).toBe(key(8).toBase58());
    expect(review.vaultPda).toBe(vault);
  });

  it.each(['initialize_vault', 'set_authority', 'bind_vault', 'set_vault_ix_permission', 'toString'])(
    'keeps %s outside the supported backend actions',
    (instructionName) => {
      expect(supportsCuratorOperation(instructionName)).toBe(false);
      expect(() => backendPrepareRequest(wallet, buildCuratorOperationSimulation({ instructionName }))).toThrow('not yet supported');
    }
  );
});

it('labels standard instructions through the Solana SDK', () => {
  const initializeAccount2 = getInitializeAccount2Instruction({
    account: address(key(13).toBase58()),
    mint: address(key(14).toBase58()),
    owner: address(key(1).toBase58()),
  });
  const transaction = new Transaction({ feePayer: key(1), recentBlockhash: key(11).toBase58() }).add(
    SystemProgram.nonceAdvance({ noncePubkey: key(12), authorizedPubkey: key(1) }),
    new TransactionInstruction({
      programId: new PublicKey(initializeAccount2.programAddress),
      keys: initializeAccount2.accounts.map((meta) => ({
        pubkey: new PublicKey(meta.address),
        isSigner: isSignerRole(meta.role),
        isWritable: isWritableRole(meta.role),
      })),
      data: Buffer.from(initializeAccount2.data),
    })
  );
  const [preview] = describePreparedCuratorAction({
    action: 'execute-proxy',
    label: 'Review',
    description: '',
    priceSensitive: false,
    expiresAt: null,
    transaction: transaction.serialize({ requireAllSignatures: false, verifySignatures: false }),
  });
  expect(preview.instructions.map((instruction) => instruction.instruction)).toEqual(['system::advance_nonce_account', 'spl_token::initialize_account2']);
});
