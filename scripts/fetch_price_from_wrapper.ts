import { programWithId, readKeypairFile } from './lib/common';
import os from 'os';

import type { OracleWrapper } from '../target/types/oracle_wrapper';
import oracleIdl from '../target/idl/oracle_wrapper.json';
import { clusterApiUrl, Connection, PublicKey } from '@solana/web3.js';
import { AnchorProvider, BN, Wallet } from '@anchor-lang/core';

// keypair for payer
const SIGNER_KEYPAIR_PATH = `${os.homedir()}/.config/solana/oracle-wrapper.json`;

async function main(): Promise<void> {
  if (process.argv.length < 4) {
    console.error('Usage:');
    console.error('npx tsx fetch_price_from_wrapper.ts <oracle wrapper program> <oracle wrapper id> [<oracle account>]');
    console.error(
      'Example: \n' +
        'To read a local or cached value:\n' +
        '    npx tsx fetch_price_from_wrapper.ts 5uMXVhmYpJLiWAx4KxoZjXFAYHtK6AuPxDVBoubWin1z 234401097561745\n' +
        'To read from a push oracle\n' +
        '    npx tsx fetch_price_from_wrapper.ts 5uMXVhmYpJLiWAx4KxoZjXFAYHtK6AuPxDVBoubWin1z 234401097561745 Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX'
    );
    process.exit(1);
  }

  let signer = readKeypairFile(SIGNER_KEYPAIR_PATH);

  let oracleProgramId = new PublicKey(process.argv[2]);
  let oracleId = new BN(process.argv[3]);
  console.log(`Oracle ID: [${oracleId}]`);

  const connection = new Connection(clusterApiUrl('devnet'));
  const provider = new AnchorProvider(connection, new Wallet(signer));
  const oracleProgram = programWithId<OracleWrapper>(oracleIdl, oracleProgramId, provider);

  const [oracleWrapper] = PublicKey.findProgramAddressSync([Buffer.from('oracle_wrapper'), oracleId.toArrayLike(Buffer, 'le', 8)], oracleProgramId);

  const priceFeed =
    process.argv.length == 5
      ? new PublicKey(process.argv[4])
      : PublicKey.findProgramAddressSync([Buffer.from('price'), oracleId.toArrayLike(Buffer, 'le', 8)], oracleProgramId)[0];

  console.log(`Invoking oracle with id [${oracleId}]`);

  let price = await oracleProgram.methods
    .fetchPrice()
    .accounts({
      wrapperConfig: oracleWrapper,
      priceFeed,
    })
    .signers([signer])
    .view();

  console.log(`Fetched price [${price / 1_000_000}]`);
}

main();
