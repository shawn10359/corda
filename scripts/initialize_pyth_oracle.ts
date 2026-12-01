import { die, hexStringToBytes, parseFlags, programWithId, readKeypairFile, requireFlag, rpcConnection } from './lib/common';
import * as crypto from 'crypto';

import type { OracleWrapper } from '../target/types/oracle_wrapper';
import oracleIdl from '../target/idl/oracle_wrapper.json';
import { PublicKey } from '@solana/web3.js';
import { AnchorProvider, BN, Wallet } from '@anchor-lang/core';

const USAGE =
  'npx tsx initialize_pyth_oracle.ts --rpc-url=<url> --program=<oracle wrapper program> --feed-id=<pyth feed id> ' +
  '--staleness-seconds=<n> --payer=<payer keypair file> --admin=<admin keypair file>';

const PYTH_PUSH_ORACLE = new PublicKey('pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT');

// Pyth sponsors updates to shard 0 only.
const SHARD = 0;

const randomU64 = (): number => crypto.randomInt(1, 2 ** 48);

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const rpcUrl = requireFlag(flags, 'rpc-url', USAGE);
  const oracleProgramId = new PublicKey(requireFlag(flags, 'program', USAGE));
  const feedId = requireFlag(flags, 'feed-id', USAGE).replace(/^0x/, '');
  const stalenessSeconds = Number(requireFlag(flags, 'staleness-seconds', USAGE));
  if (!Number.isInteger(stalenessSeconds) || stalenessSeconds <= 0 || stalenessSeconds > 0xffffffff) {
    die(`--staleness-seconds=${flags['staleness-seconds']} must be a positive u32`);
  }
  const payer = readKeypairFile(requireFlag(flags, 'payer', USAGE));
  const admin = readKeypairFile(requireFlag(flags, 'admin', USAGE));

  const provider = new AnchorProvider(rpcConnection(rpcUrl), new Wallet(payer));
  const oracleProgram = programWithId<OracleWrapper>(oracleIdl, oracleProgramId, provider);

  const oracleId = new BN(randomU64());
  const [oracleWrapper] = PublicKey.findProgramAddressSync([Buffer.from('oracle_wrapper'), oracleId.toArrayLike(Buffer, 'le', 8)], oracleProgramId);

  const shard = Buffer.alloc(2);
  shard.writeUint16LE(SHARD);
  const [priceFeed] = PublicKey.findProgramAddressSync([shard, Buffer.from(feedId, 'hex')], PYTH_PUSH_ORACLE);

  console.log(`Oracle ID: [${oracleId}]`);
  console.log(`Wrapper config: [${oracleWrapper}]`);
  console.log(`Price feed account: [${priceFeed}]`);
  console.log(`Staleness threshold: [${stalenessSeconds}s]`);
  console.log(`Admin: [${admin.publicKey}]`);

  const signature = await oracleProgram.methods
    .initialize({
      oracleWrapperId: oracleId,
      stalenessThresholdSeconds: stalenessSeconds,
      oracleType: { pyth: {} },
      feedId: hexStringToBytes(feedId),
    })
    .accountsPartial({
      oracleWrapper,
      payer: payer.publicKey,
      admin: admin.publicKey,
      priceFeed,
    })
    .signers([admin])
    .rpc();
  console.log(`Transaction: [${signature}]`);
}

// The connection's websocket outlives the confirmation and keeps Node running.
main()
  .then(() => process.exit(0))
  .catch((e) => die(`${e}`));
