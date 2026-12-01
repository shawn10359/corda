import { describe, it, expect } from 'vitest';
import { encodeProposalData } from '@/lib/chain/vault-instructions';

// create_investment_proposal = [9] in the live idl/vault.json.
const DISC = Uint8Array.from([9]);

describe('encodeProposalData', () => {
  it('lays out disc + u64 amount + u64 id + i64 expiry + 32B nonce', () => {
    const nonce = new Uint8Array(32).fill(7);
    const data = encodeProposalData(DISC, 5_000_000n, 3n, {
      expiresAt: 1_700_000_000n,
      nonce,
    });

    const d = DISC.length; // 1-byte tag in the current build
    expect(data.length).toBe(d + 56);
    expect(Array.from(data.slice(0, d))).toEqual(Array.from(DISC));

    const dv = new DataView(data.buffer);
    expect(dv.getBigUint64(d, true)).toBe(5_000_000n); // amount
    expect(dv.getBigUint64(d + 8, true)).toBe(3n); // proposal_id
    expect(dv.getBigInt64(d + 16, true)).toBe(1_700_000_000n); // expires_at
    expect(Array.from(data.slice(d + 24))).toEqual(Array.from(nonce));
  });

  it('rejects a nonce that is not 32 bytes', () => {
    expect(() =>
      encodeProposalData(DISC, 1n, 1n, {
        expiresAt: 0n,
        nonce: new Uint8Array(16),
      })
    ).toThrow(/32 bytes/);
  });
});
