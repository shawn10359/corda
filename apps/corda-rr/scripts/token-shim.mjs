// Temporary bridge that lets the web3.js-based scripts here use @solana-program/token. Delete it
// once the scripts move to @solana/kit and call @solana-program/token directly.
//
// The helpers keep @solana/spl-token's signatures, so callers only change their import. Each
// @solana/kit instruction is converted to a web3.js TransactionInstruction, and a signer account
// is given to the builder as a no-op kit signer, which only marks its role.
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import { address, createNoopSigner, isSignerRole, isWritableRole } from '@solana/kit';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  getCreateAssociatedTokenIdempotentInstruction,
  getMintToInstruction,
} from '@solana-program/token';

export const TOKEN_PROGRAM_ID = new PublicKey(TOKEN_PROGRAM_ADDRESS);
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ADDRESS);

const toAddress = (key) => address(key.toBase58());

function toLegacy(instruction) {
  return new TransactionInstruction({
    programId: new PublicKey(instruction.programAddress),
    keys: instruction.accounts.map((meta) => ({
      pubkey: new PublicKey(meta.address),
      isSigner: isSignerRole(meta.role),
      isWritable: isWritableRole(meta.role),
    })),
    data: Buffer.from(instruction.data),
  });
}

export function getAssociatedTokenAddressSync(mint, owner, allowOwnerOffCurve = false, programId = TOKEN_PROGRAM_ID) {
  if (!allowOwnerOffCurve && !PublicKey.isOnCurve(owner.toBuffer())) {
    throw new Error(`token account owner ${owner.toBase58()} is off curve`);
  }
  const [ata] = PublicKey.findProgramAddressSync([owner.toBuffer(), programId.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID);
  return ata;
}

export function createAssociatedTokenAccountIdempotentInstruction(payer, associatedToken, owner, mint, programId = TOKEN_PROGRAM_ID) {
  return toLegacy(
    getCreateAssociatedTokenIdempotentInstruction({
      payer: createNoopSigner(toAddress(payer)),
      ata: toAddress(associatedToken),
      owner: toAddress(owner),
      mint: toAddress(mint),
      tokenProgram: toAddress(programId),
    })
  );
}

export function createMintToInstruction(mint, destination, authority, amount, multiSigners = [], programId = TOKEN_PROGRAM_ID) {
  return toLegacy(
    getMintToInstruction(
      {
        mint: toAddress(mint),
        token: toAddress(destination),
        // A multisig authority doesn't sign itself; its signers do.
        mintAuthority: multiSigners.length ? toAddress(authority) : createNoopSigner(toAddress(authority)),
        amount,
        multiSigners: multiSigners.map((signer) => createNoopSigner(toAddress(signer.publicKey))),
      },
      { programAddress: toAddress(programId) }
    )
  );
}
