// Temporary bridge that lets the web3.js-based tests and local scripts use @solana-program/token.
// Delete it once they move to @solana/kit and call @solana-program/token directly.
//
// The helpers keep @solana/spl-token's signatures, so callers only change their import. Each
// @solana/kit instruction is converted to a web3.js TransactionInstruction and sent with the
// web3.js signers, and a signer account is given to the builder as a no-op kit signer, which only
// marks its role.
import { type Instruction, address, createNoopSigner, isSignerRole, isWritableRole, unwrapOption } from '@solana/kit';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  AccountState,
  TOKEN_PROGRAM_ADDRESS,
  getCreateAssociatedTokenIdempotentInstruction,
  getCreateAssociatedTokenInstruction,
  getInitializeAccountInstruction,
  getInitializeMint2Instruction,
  getMintDecoder,
  getMintSize,
  getMintToInstruction,
  getTokenDecoder,
  getTokenSize,
  getTransferCheckedInstruction,
  getTransferInstruction,
} from '@solana-program/token';
import {
  type Commitment,
  type ConfirmOptions,
  type Connection,
  Keypair,
  PublicKey,
  type Signer,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  type TransactionSignature,
  sendAndConfirmTransaction,
} from '@solana/web3.js';

export const TOKEN_PROGRAM_ID = new PublicKey(TOKEN_PROGRAM_ADDRESS);
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ADDRESS);

export interface Account {
  address: PublicKey;
  mint: PublicKey;
  owner: PublicKey;
  amount: bigint;
  delegate: PublicKey | null;
  delegatedAmount: bigint;
  isFrozen: boolean;
  closeAuthority: PublicKey | null;
}

export interface Mint {
  address: PublicKey;
  mintAuthority: PublicKey | null;
  supply: bigint;
  decimals: number;
  freezeAuthority: PublicKey | null;
}

function toAddress(key: PublicKey) {
  return address(key.toBase58());
}

function signerFor(key: PublicKey) {
  return createNoopSigner(toAddress(key));
}

// A multisig authority doesn't sign itself; its signers do.
function authorityFor(key: PublicKey, multiSigners: Signer[]) {
  return multiSigners.length ? toAddress(key) : signerFor(key);
}

function toPublicKey(key: string | null): PublicKey | null {
  return key === null ? null : new PublicKey(key);
}

function toLegacy(instruction: Instruction): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(instruction.programAddress),
    keys: (instruction.accounts ?? []).map((meta) => ({
      pubkey: new PublicKey(meta.address),
      isSigner: isSignerRole(meta.role),
      isWritable: isWritableRole(meta.role),
    })),
    data: Buffer.from(instruction.data ?? []),
  });
}

function authorityAndSigners(authority: Signer | PublicKey, multiSigners: Signer[]) {
  return authority instanceof PublicKey ? { authority, signers: multiSigners } : { authority: authority.publicKey, signers: [authority, ...multiSigners] };
}

export function getAssociatedTokenAddressSync(
  mint: PublicKey,
  owner: PublicKey,
  allowOwnerOffCurve = false,
  programId = TOKEN_PROGRAM_ID,
  associatedTokenProgramId = ASSOCIATED_TOKEN_PROGRAM_ID
): PublicKey {
  if (!allowOwnerOffCurve && !PublicKey.isOnCurve(owner.toBuffer())) {
    throw new Error(`token account owner ${owner.toBase58()} is off curve`);
  }
  const [ata] = PublicKey.findProgramAddressSync([owner.toBuffer(), programId.toBuffer(), mint.toBuffer()], associatedTokenProgramId);
  return ata;
}

export function createAssociatedTokenAccountIdempotentInstruction(
  payer: PublicKey,
  associatedToken: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  programId = TOKEN_PROGRAM_ID
): TransactionInstruction {
  return toLegacy(
    getCreateAssociatedTokenIdempotentInstruction({
      payer: signerFor(payer),
      ata: toAddress(associatedToken),
      owner: toAddress(owner),
      mint: toAddress(mint),
      tokenProgram: toAddress(programId),
    })
  );
}

export function createTransferInstruction(
  source: PublicKey,
  destination: PublicKey,
  owner: PublicKey,
  amount: number | bigint,
  multiSigners: Signer[] = [],
  programId = TOKEN_PROGRAM_ID
): TransactionInstruction {
  return toLegacy(
    getTransferInstruction(
      {
        source: toAddress(source),
        destination: toAddress(destination),
        authority: authorityFor(owner, multiSigners),
        amount,
        multiSigners: multiSigners.map((signer) => signerFor(signer.publicKey)),
      },
      { programAddress: toAddress(programId) }
    )
  );
}

export function createTransferCheckedInstruction(
  source: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  owner: PublicKey,
  amount: number | bigint,
  decimals: number,
  multiSigners: Signer[] = [],
  programId = TOKEN_PROGRAM_ID
): TransactionInstruction {
  return toLegacy(
    getTransferCheckedInstruction(
      {
        source: toAddress(source),
        mint: toAddress(mint),
        destination: toAddress(destination),
        authority: authorityFor(owner, multiSigners),
        amount,
        decimals,
        multiSigners: multiSigners.map((signer) => signerFor(signer.publicKey)),
      },
      { programAddress: toAddress(programId) }
    )
  );
}

export async function createMint(
  connection: Connection,
  payer: Signer,
  mintAuthority: PublicKey,
  freezeAuthority: PublicKey | null,
  decimals: number,
  keypair = Keypair.generate(),
  confirmOptions?: ConfirmOptions,
  programId = TOKEN_PROGRAM_ID
): Promise<PublicKey> {
  const space = getMintSize();
  const transaction = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: keypair.publicKey,
      space,
      lamports: await connection.getMinimumBalanceForRentExemption(space),
      programId,
    }),
    toLegacy(
      getInitializeMint2Instruction(
        {
          mint: toAddress(keypair.publicKey),
          decimals,
          mintAuthority: toAddress(mintAuthority),
          freezeAuthority: freezeAuthority ? toAddress(freezeAuthority) : null,
        },
        { programAddress: toAddress(programId) }
      )
    )
  );
  await sendAndConfirmTransaction(connection, transaction, [payer, keypair], confirmOptions);
  return keypair.publicKey;
}

// Without a keypair this creates the owner's associated token account, as @solana/spl-token does.
export async function createAccount(
  connection: Connection,
  payer: Signer,
  mint: PublicKey,
  owner: PublicKey,
  keypair?: Keypair,
  confirmOptions?: ConfirmOptions,
  programId = TOKEN_PROGRAM_ID
): Promise<PublicKey> {
  if (!keypair) {
    const ata = getAssociatedTokenAddressSync(mint, owner, false, programId);
    const transaction = new Transaction().add(
      toLegacy(
        getCreateAssociatedTokenInstruction({
          payer: signerFor(payer.publicKey),
          ata: toAddress(ata),
          owner: toAddress(owner),
          mint: toAddress(mint),
          tokenProgram: toAddress(programId),
        })
      )
    );
    await sendAndConfirmTransaction(connection, transaction, [payer], confirmOptions);
    return ata;
  }

  const space = getTokenSize();
  const transaction = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: keypair.publicKey,
      space,
      lamports: await connection.getMinimumBalanceForRentExemption(space),
      programId,
    }),
    toLegacy(
      getInitializeAccountInstruction(
        {
          account: toAddress(keypair.publicKey),
          mint: toAddress(mint),
          owner: toAddress(owner),
        },
        { programAddress: toAddress(programId) }
      )
    )
  );
  await sendAndConfirmTransaction(connection, transaction, [payer, keypair], confirmOptions);
  return keypair.publicKey;
}

export async function mintTo(
  connection: Connection,
  payer: Signer,
  mint: PublicKey,
  destination: PublicKey,
  authority: Signer | PublicKey,
  amount: number | bigint,
  multiSigners: Signer[] = [],
  confirmOptions?: ConfirmOptions,
  programId = TOKEN_PROGRAM_ID
): Promise<TransactionSignature> {
  const { authority: authorityKey, signers } = authorityAndSigners(authority, multiSigners);
  const transaction = new Transaction().add(
    toLegacy(
      getMintToInstruction(
        {
          mint: toAddress(mint),
          token: toAddress(destination),
          mintAuthority: authorityFor(authorityKey, multiSigners),
          amount,
          multiSigners: multiSigners.map((signer) => signerFor(signer.publicKey)),
        },
        { programAddress: toAddress(programId) }
      )
    )
  );
  return sendAndConfirmTransaction(connection, transaction, [payer, ...signers], confirmOptions);
}

async function fetchOwnedData(connection: Connection, key: PublicKey, commitment: Commitment | undefined, programId: PublicKey) {
  const info = await connection.getAccountInfo(key, commitment);
  if (!info) throw new Error(`account ${key.toBase58()} not found`);
  if (!info.owner.equals(programId)) {
    throw new Error(`account ${key.toBase58()} is not owned by ${programId.toBase58()}`);
  }
  return info.data;
}

export async function getAccount(connection: Connection, key: PublicKey, commitment?: Commitment, programId = TOKEN_PROGRAM_ID): Promise<Account> {
  const data = await fetchOwnedData(connection, key, commitment, programId);
  const token = getTokenDecoder().decode(data);
  return {
    address: key,
    mint: new PublicKey(token.mint),
    owner: new PublicKey(token.owner),
    amount: token.amount,
    delegate: toPublicKey(unwrapOption(token.delegate)),
    delegatedAmount: token.delegatedAmount,
    isFrozen: token.state === AccountState.Frozen,
    closeAuthority: toPublicKey(unwrapOption(token.closeAuthority)),
  };
}

export async function getMint(connection: Connection, key: PublicKey, commitment?: Commitment, programId = TOKEN_PROGRAM_ID): Promise<Mint> {
  const data = await fetchOwnedData(connection, key, commitment, programId);
  const mint = getMintDecoder().decode(data);
  return {
    address: key,
    mintAuthority: toPublicKey(unwrapOption(mint.mintAuthority)),
    supply: mint.supply,
    decimals: mint.decimals,
    freezeAuthority: toPublicKey(unwrapOption(mint.freezeAuthority)),
  };
}
