// @vitest-environment node
// web3.js cannot derive a program address under the default jsdom environment.
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { decodeTokenIdentity, deriveMetadataPda, tokenLabel } from '@/lib/chain/token-metadata';

const MAX = { name: 32, symbol: 10, uri: 200 } as const;

/** A metadata account. `padded` is how the legacy create instruction writes it:
 *  the declared length is the field maximum and the text is NUL-padded to it. */
function metadataAccount(name: string, symbol: string, padded = true): Buffer {
  const field = (text: string, max: number) => {
    const length = padded ? max : Buffer.byteLength(text);
    const bytes = Buffer.alloc(4 + length);
    bytes.writeUInt32LE(length, 0);
    bytes.write(text, 4, 'utf8');
    return bytes;
  };
  return Buffer.concat([
    Buffer.alloc(65, 7), // key, update authority, mint
    field(name, MAX.name),
    field(symbol, MAX.symbol),
    field('', MAX.uri),
  ]);
}

describe('decodeTokenIdentity', () => {
  it('decodes NUL-padded fields', () => {
    expect(decodeTokenIdentity(metadataAccount('EPIC DEMO', 'EPIC'))).toEqual({
      name: 'EPIC DEMO',
      symbol: 'EPIC',
    });
  });

  it('decodes exact-length fields', () => {
    expect(decodeTokenIdentity(metadataAccount('USD Coin', 'USDC', false))).toEqual({ name: 'USD Coin', symbol: 'USDC' });
  });

  it('reports an empty field as absent rather than as an empty label', () => {
    expect(decodeTokenIdentity(metadataAccount('EPIC DEMO', ''))).toEqual({
      name: 'EPIC DEMO',
      symbol: null,
    });
  });

  it('rejects an account too short to hold the fields', () => {
    expect(decodeTokenIdentity(metadataAccount('EPIC', 'EPIC').subarray(0, 80))).toBeNull();
  });

  it('rejects an account of any other type', () => {
    expect(decodeTokenIdentity(Buffer.alloc(200, 0xff))).toBeNull();
  });
});

describe('tokenLabel', () => {
  it('prefers the symbol', () => {
    expect(tokenLabel({ name: 'EPIC DEMO', symbol: 'EPIC' })).toBe('EPIC');
  });

  it('falls back to the name, then to null', () => {
    expect(tokenLabel({ name: 'EPIC DEMO', symbol: null })).toBe('EPIC DEMO');
    expect(tokenLabel({ name: null, symbol: null })).toBeNull();
    expect(tokenLabel(null)).toBeNull();
  });
});

describe('deriveMetadataPda', () => {
  // The demo vToken mint and the metadata account it actually has on devnet.
  it('derives the metadata account of a mint', () => {
    expect(deriveMetadataPda(new PublicKey('GPZ5Zf7xZVCCK6L6WU2fediSiuwVLNiiR9fqP6BFESQG')).toBase58()).toBe('284fgVtY8uZBEGv7hrZUjgfFhxEYjAiiVswtGqZbWq3A');
  });
});
