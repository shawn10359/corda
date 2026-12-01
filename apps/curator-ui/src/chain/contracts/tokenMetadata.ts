// Read a mint's Metaplex metadata, for the name and symbol the UI labels
// amounts with. Creating the account is optional — protocol-init skips it for a
// mint it did not create, and the devnet stablecoin has none — so anything
// missing or undecodable reads as null and the caller keeps its own label.
import { Buffer } from 'buffer';
import { Connection, PublicKey } from '@solana/web3.js';

const METADATA_PROGRAM_ID = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');

/** key(1) + update_authority(32) + mint(32), then name, symbol and uri. */
const DATA_OFFSET = 65;
/** Metaplex's own maximum, for the uri — the longest of the three. */
const MAX_STRING_LEN = 200;
const METADATA_READ_TIMEOUT_MS = 5_000;

export interface TokenIdentity {
  name: string | null;
  symbol: string | null;
}

export function deriveMetadataAddress(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('metadata'), METADATA_PROGRAM_ID.toBuffer(), mint.toBuffer()], METADATA_PROGRAM_ID)[0];
}

// A borsh string, which the legacy create instruction right-pads with NULs to
// the field's maximum, so the declared length is not the length of the text.
function readString(data: Buffer, offset: number): { value: string | null; next: number } | null {
  if (data.length < offset + 4) return null;
  const length = data.readUInt32LE(offset);
  const end = offset + 4 + length;
  if (length > MAX_STRING_LEN || data.length < end) return null;
  const text = data
    .subarray(offset + 4, end)
    .toString('utf8')
    .split('\0')[0];
  return { value: text.trim() || null, next: end };
}

export function decodeTokenIdentity(data: Buffer): TokenIdentity | null {
  const name = readString(data, DATA_OFFSET);
  const symbol = name && readString(data, name.next);
  if (!name || !symbol) return null;
  return { name: name.value, symbol: symbol.value };
}

/** What to show next to an amount: the symbol, or the name when there is none. */
export function tokenLabel(identity: TokenIdentity | null): string | null {
  return identity?.symbol ?? identity?.name ?? null;
}

/**
 * Labels for `mints`, positionally, with null for each one without metadata.
 * Never rejects and never outlasts its own timeout: a label is decoration, and
 * the vault read it accompanies must not fail over one.
 */
export async function fetchTokenLabels(connection: Connection, mints: PublicKey[]): Promise<(string | null)[]> {
  const absent = mints.map(() => null);
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<(string | null)[]>((resolve) => {
      timeoutId = setTimeout(() => resolve(absent), METADATA_READ_TIMEOUT_MS);
    });
    const read = connection
      .getMultipleAccountsInfo(mints.map(deriveMetadataAddress), 'confirmed')
      .then((accounts) => accounts.map((account) => (account ? tokenLabel(decodeTokenIdentity(Buffer.from(account.data))) : null)));
    return await Promise.race([read, timeout]);
  } catch {
    return absent;
  } finally {
    clearTimeout(timeoutId);
  }
}
