import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodePriceAccount } from '@/lib/chain/vault-reads';

// Devnet USDC/USD PriceUpdateV2 account (Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX),
// as the Pyth receiver wrote it: Full verification, price 99986289 × 10^-8.
const PYTH_USDC_USD = Buffer.from(
  'IvEjY51+9M2+k5qDCfVkBxh//zCsVLFpSYvpn22OG/1CRGgM1PfR4gHqoCDGHMR5cSgTRhzhU4lKlqbACyHtDPwnmNH5qenJSnGr9QUAAAAA030AAAAAAAD4////nz/GagAAAACeP8ZqAAAAAMCt9QUAAAAAV3gAAAAAAAAZe04eAAAAAAA=',
  'base64'
);

function disc(name: string): Buffer {
  return createHash('sha256').update(`account:${name}`).digest().subarray(0, 8);
}

describe('decodePriceAccount', () => {
  it('decodes an oracle-wrapper PriceFeed', () => {
    const data = Buffer.alloc(25);
    disc('PriceFeed').copy(data, 0);
    data.writeBigUInt64LE(1_079_000n, 8);
    data.writeUInt8(6, 16);
    expect(decodePriceAccount(data)).toBeCloseTo(1.079, 9);
  });

  it('decodes a Pyth PriceUpdateV2 with Full verification', () => {
    expect(decodePriceAccount(PYTH_USDC_USD)).toBeCloseTo(0.99986289, 9);
  });

  it('decodes a Pyth PriceUpdateV2 with Partial verification', () => {
    // Partial { num_signatures } takes two bytes, shifting the message by one.
    const data = Buffer.concat([PYTH_USDC_USD.subarray(0, 40), Buffer.from([0x00, 0x05]), PYTH_USDC_USD.subarray(41, 133)]);
    expect(decodePriceAccount(data)).toBeCloseTo(0.99986289, 9);
  });

  it('rejects an account of any other type', () => {
    const data = Buffer.from(PYTH_USDC_USD);
    disc('WrapperConfig').copy(data, 0);
    expect(decodePriceAccount(data)).toBeNull();
  });
});
