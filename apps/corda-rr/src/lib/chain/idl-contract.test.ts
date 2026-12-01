import { describe, it, expect } from 'vitest';
import vaultIdl from '@/lib/chain/idl/vault.json';
import { INVESTMENT_DISCRIMINATOR, REDEMPTION_DISCRIMINATOR } from '@/lib/chain/vault-instructions';
import { INVESTMENT_PROPOSAL_DISC, REDEMPTION_PROPOSAL_DISC, INV_OFF, RED_OFF, STATUS_NAMES } from '@/lib/chain/proposals';
import { OFF } from '@/lib/chain/vault-reads';
import { DEFAULT_PROGRAM_IDS } from '@/lib/chain/program-ids';

// Binds the hand-rolled chain constants to the generated IDL. idl/vault.json is a
// symlink into target/idl, so this resolves only after scripts/build-idls.sh. The shipped browser
// code transcribes discriminators and struct offsets by hand to keep the IDL out of
// the bundle; this test is what guarantees the transcription still matches the program.

const idl = vaultIdl as unknown as {
  address: string;
  instructions: { name: string; discriminator: number[] }[];
  accounts: { name: string; discriminator: number[] }[];
  types: {
    name: string;
    type: {
      fields?: { name: string; type: unknown }[];
      variants?: { name: string }[];
    };
  }[];
};

const instructionTag = (name: string): Uint8Array => {
  const found = idl.instructions.find((i) => i.name === name);
  if (!found) throw new Error(`instruction ${name} missing from IDL`);
  return Uint8Array.from(found.discriminator);
};

const accountDiscriminator = (name: string): Uint8Array => {
  const found = idl.accounts.find((a) => a.name === name);
  if (!found) throw new Error(`account ${name} missing from IDL`);
  return Uint8Array.from(found.discriminator);
};

const structFields = (name: string): { name: string; type: unknown }[] => {
  const found = idl.types.find((t) => t.name === name);
  if (!found?.type.fields) throw new Error(`struct ${name} missing from IDL`);
  return found.type.fields;
};

// Byte size of the types these structs use. Throws on an unknown type so an
// unhandled field can't silently shift the offsets below.
const PRIMITIVE_SIZE: Record<string, number> = {
  u8: 1,
  u16: 2,
  u64: 8,
  i64: 8,
  pubkey: 32,
};
const fieldSize = (type: unknown): number => {
  if (typeof type === 'string' && type in PRIMITIVE_SIZE) return PRIMITIVE_SIZE[type];
  // A `defined` reference here is ProposalStatus, a fieldless enum → one discriminant byte.
  if (typeof type === 'object' && type !== null && 'defined' in type) return 1;
  // Vault's reserve bands, e.g. `_reserved_u64: [u64; 16]`.
  if (typeof type === 'object' && type !== null && 'array' in type) {
    const [inner, count] = (type as { array: [unknown, number] }).array;
    return fieldSize(inner) * count;
  }
  throw new Error(`unsized field type: ${JSON.stringify(type)}`);
};

// Byte offset of the requested (snake_case) fields. Starts at 8 for the account
// discriminator that precedes the struct on-chain, and stops once every requested
// field is placed — so the trailing variable-length `_reserved` (Vec<u8>) past the
// fields the UI reads is never sized. An unsized field *before* a requested one still
// throws via fieldSize, since its successors' offsets are then genuinely uncomputable.
const offsetsOf = (structName: string, needed: string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  let at = 8;
  for (const field of structFields(structName)) {
    out[field.name] = at;
    if (needed.every((name) => name in out)) return out;
    at += fieldSize(field.type);
  }
  return out;
};

describe('vault IDL contract', () => {
  it('vault program address matches the hand-coded default', () => {
    expect(idl.address).toBe(DEFAULT_PROGRAM_IDS.vault);
  });

  it('instruction tags match', () => {
    expect(INVESTMENT_DISCRIMINATOR).toEqual(instructionTag('create_investment_proposal'));
    expect(REDEMPTION_DISCRIMINATOR).toEqual(instructionTag('create_redemption_proposal'));
  });

  it('account discriminators match', () => {
    expect(INVESTMENT_PROPOSAL_DISC).toEqual(accountDiscriminator('InvestmentProposal'));
    expect(REDEMPTION_PROPOSAL_DISC).toEqual(accountDiscriminator('RedemptionProposal'));
  });

  it('ProposalStatus variant order matches the decode table', () => {
    const variants = idl.types.find((t) => t.name === 'ProposalStatus')?.type.variants;
    expect(variants?.map((v) => v.name)).toEqual(STATUS_NAMES);
  });

  it('Vault byte offsets match the IDL layout', () => {
    const off = offsetsOf('Vault', [
      'min_investment',
      'entry_fee_bps',
      'exit_fee_bps',
      'deposits_paused',
      'redemptions_paused',
      'emergency_stop',
      'compliance_authority',
      'stablecoin_mint',
      'vtoken_mint',
      'stablecoin_vault',
      'vtoken_vault',
      'vtoken_oracle_wrapper_config',
      'vtoken_price_feed',
      'stablecoin_oracle_wrapper_config',
      'stablecoin_price_feed',
    ]);
    expect(OFF).toEqual({
      minInvestment: off.min_investment,
      entryFeeBps: off.entry_fee_bps,
      exitFeeBps: off.exit_fee_bps,
      depositsPaused: off.deposits_paused,
      redemptionsPaused: off.redemptions_paused,
      emergencyStop: off.emergency_stop,
      complianceAuthority: off.compliance_authority,
      stablecoinMint: off.stablecoin_mint,
      vtokenMint: off.vtoken_mint,
      stablecoinVault: off.stablecoin_vault,
      vtokenVault: off.vtoken_vault,
      vtokenOracleWrapperConfig: off.vtoken_oracle_wrapper_config,
      vtokenPriceFeed: off.vtoken_price_feed,
      stablecoinOracleWrapperConfig: off.stablecoin_oracle_wrapper_config,
      stablecoinPriceFeed: off.stablecoin_price_feed,
    });
  });

  it('InvestmentProposal byte offsets match the IDL layout', () => {
    const off = offsetsOf('InvestmentProposal', ['vault', 'investor', 'stablecoin_amount', 'created_at', 'updated_at', 'status', 'proposal_id']);
    expect(INV_OFF).toMatchObject({
      vault: off.vault,
      investor: off.investor,
      stablecoinAmount: off.stablecoin_amount,
      createdAt: off.created_at,
      updatedAt: off.updated_at,
      status: off.status,
      proposalId: off.proposal_id,
    });
  });

  it('RedemptionProposal byte offsets match the IDL layout', () => {
    const off = offsetsOf('RedemptionProposal', [
      'vault',
      'investor',
      'vtoken_amount',
      'expected_stablecoin_amount',
      'created_at',
      'updated_at',
      'status',
      'proposal_id',
    ]);
    expect(RED_OFF).toMatchObject({
      vault: off.vault,
      investor: off.investor,
      vtokenAmount: off.vtoken_amount,
      expectedStablecoinAmount: off.expected_stablecoin_amount,
      createdAt: off.created_at,
      updatedAt: off.updated_at,
      status: off.status,
      proposalId: off.proposal_id,
    });
  });
});
