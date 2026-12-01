import { die, programWithId, readKeypairFile } from './lib/common';
import os from 'os';
import * as crypto from 'crypto';

import type { OracleWrapper } from '../target/types/oracle_wrapper';
import oracleIdl from '../target/idl/oracle_wrapper.json';
import { Cluster, clusterApiUrl, Connection, PublicKey } from '@solana/web3.js';
import { AnchorProvider, BN, Wallet } from '@anchor-lang/core';
import { hexStringToBytes } from './lib/common';

const randomU64 = (): number => crypto.randomInt(1, 2 ** 48);

// keypair for payer
const SIGNER_KEYPAIR_PATH = `${os.homedir()}/.config/solana/oracle-wrapper.json`;

function extractFeedType(feedType: string) {
  switch (feedType) {
    case 'v3':
      return { chainLinkStreamCacheV3: {} };
    case 'v9':
      return { chainLinkStreamCacheV9: {} };
  }
  console.error(`Invalid oracle feed type [${feedType}], possible values are v3 and v9`);
  process.exit(1);
}

async function main(): Promise<void> {
  if (process.argv.length < 6) {
    console.error('Usage:');
    console.error('npx tsx initialize_chainlink_cache.ts <mainnet|devnet> <feed id> <oracle wrapper program> <feed type>');
    console.error('Feed type can be v3 or v9 (see chainlink documentation)');
    console.error(
      'Example: npx tsx initialize_chainlink_cache.ts 0x000359843a543ee2fe414dc14c7e7920ef10f4372990b79d6361cdc0dd1ba782 5uMXVhmYpJLiWAx4KxoZjXFAYHtK6AuPxDVBoubWin1z v3'
    );
    process.exit(1);
  }

  let signer = readKeypairFile(SIGNER_KEYPAIR_PATH);

  let network: Cluster = process.argv[2] === 'mainnet' ? 'mainnet-beta' : 'devnet';
  let feedId = process.argv[3];
  let oracleProgramId = new PublicKey(process.argv[4]);
  let oracleType = extractFeedType(process.argv[5]);

  let oracleId = new BN(randomU64());

  const connection = new Connection(clusterApiUrl(network));
  const provider = new AnchorProvider(connection, new Wallet(signer));
  const oracleProgram = programWithId<OracleWrapper>(oracleIdl, oracleProgramId, provider);

  const [oracleWrapper] = PublicKey.findProgramAddressSync([Buffer.from('oracle_wrapper'), oracleId.toArrayLike(Buffer, 'le', 8)], oracleProgramId);

  const [priceFeed] = PublicKey.findProgramAddressSync([Buffer.from('price'), oracleId.toArrayLike(Buffer, 'le', 8)], oracleProgramId);

  console.log(`Solana cluster: [${network}]`);
  console.log(`Oracle ID: [${oracleId}]`);
  console.log(`Wrapper Config [${oracleWrapper}]`);
  console.log(`Wrapper price feed [${priceFeed}]`);

  await oracleProgram.methods
    .initializePullCache({
      oracleWrapperId: oracleId,
      stalenessThresholdSeconds: 345600,
      oracleType,
      feedId: hexStringToBytes(feedId),
    })
    .accountsPartial({
      oracleWrapper,
      payer: signer.publicKey,
      admin: signer.publicKey,
      priceFeed: priceFeed,
    })
    .signers([signer])
    .rpc();
}

main().catch((e) => die(`${e}`));
