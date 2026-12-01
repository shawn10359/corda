import { createClient, decodeReport, LogLevel, getReportVersion, formatReport } from '@chainlink/data-streams-sdk';
import 'dotenv/config';
import { programWithId, readKeypairFile } from './lib/common';
import { Cluster, clusterApiUrl, Connection, PublicKey } from '@solana/web3.js';
import { AnchorProvider, BN, Wallet } from '@anchor-lang/core';
import type { OracleWrapper } from '../target/types/oracle_wrapper';
import oracleIdl from '../target/idl/oracle_wrapper.json';
import os from 'os';
import { hexStringToBytes } from './lib/common';
import * as snappy from 'snappy';

// Data Streams Verifier Program ID on Devnet and Mainnet
const VERIFIER_PROGRAM_ID = new PublicKey('Gt9S41PtjR58CbG9JhJ3J6vxesqrNAswbWYbLNTMZA3c');

// keypair for payer
const SIGNER_KEYPAIR_PATH = `${os.homedir()}/.config/solana/oracle-wrapper.json`;

interface Configuration {
  restEndpoint: string;
  websocketEndpoint: string;
  solanaNetwork: Cluster;
  solanaAccessController: PublicKey;
}

class DevnetConfig implements Configuration {
  restEndpoint: string = 'https://api.testnet-dataengine.chain.link';
  websocketEndpoint: string = 'wss://ws.testnet-dataengine.chain.link';
  solanaNetwork: Cluster = 'devnet';
  solanaAccessController: PublicKey = new PublicKey('2k3DsgwBoqrnvXKVvd7jX7aptNxdcRBdcd5HkYsGgbrb');
}

class MainnetConfig implements Configuration {
  restEndpoint: string = 'https://api.dataengine.chain.link';
  websocketEndpoint: string = 'wss://ws.dataengine.chain.link';
  solanaNetwork: Cluster = 'mainnet-beta';
  solanaAccessController: PublicKey = new PublicKey('7mSn5MoBjyRLKoJShgkep8J17ueGG8rYioVAiSg5YWMF');
}

async function main() {
  if (process.argv.length < 6) {
    console.error('Usage:');
    console.error('npx tsx fetch_chainlink_report_and_push_onchain.ts <mainnet|devnet> <feed id> <oracle wrapper program> <oracle wrapper id>');
    console.error(
      'Example: npx tsx fetch_chainlink_report_and_push_onchain.ts devnet 0x000359843a543ee2fe414dc14c7e7920ef10f4372990b79d6361cdc0dd1ba782 5uMXVhmYpJLiWAx4KxoZjXFAYHtK6AuPxDVBoubWin1z 234401097561745'
    );
    process.exit(1);
  }

  // Need to suppress https cert checks for chainlink test API, they use a self signed cert
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  const network = process.argv[2];
  const feedId = process.argv[3];
  const oracleWrapperProgram = process.argv[4];
  const oracleWrapperId = process.argv[5];
  const version = getReportVersion(feedId);
  console.log(`Feed id [${feedId}], length [${feedId.length}]\nFeed version [${version}]`);

  const scriptConfig = network === 'mainnet' ? new MainnetConfig() : new DevnetConfig();

  try {
    const config = {
      apiKey: process.env.API_KEY || 'YOUR_API_KEY',
      userSecret: process.env.USER_SECRET || 'YOUR_USER_SECRET',
      endpoint: scriptConfig.restEndpoint,
      wsEndpoint: scriptConfig.websocketEndpoint,
      // Comment to disable SDK logging:
      logging: {
        logger: console,
        logLevel: LogLevel.INFO,
      },
    };

    const client = createClient(config);
    console.log(`\nFetching latest report for feed ${feedId} (${version})...\n`);

    // Get raw report data
    const report = await client.getLatestReport(feedId);
    console.log(`Raw Report Blob: ${report.fullReport}`);

    // Decode the report
    const decodedData = decodeReport(report.fullReport, report.feedID);

    // Combine decoded data with report metadata
    const decodedReport = {
      ...decodedData,
      feedID: report.feedID,
      validFromTimestamp: report.validFromTimestamp,
      observationsTimestamp: report.observationsTimestamp,
    };
    console.log(formatReport(decodedReport, version));

    let signer = readKeypairFile(SIGNER_KEYPAIR_PATH);

    let oracleProgramId = new PublicKey(oracleWrapperProgram);
    let oracleId = new BN(parseInt(oracleWrapperId));
    console.log(`Oracle ID: [${oracleId}]`);

    const signedReport = hexStringToBytes(report.fullReport);

    const connection = new Connection(clusterApiUrl(scriptConfig.solanaNetwork));
    const provider = new AnchorProvider(connection, new Wallet(signer));
    const oracleProgram = programWithId<OracleWrapper>(oracleIdl, oracleProgramId, provider);

    console.log('Creating accounts');
    const [oracleWrapper] = PublicKey.findProgramAddressSync([Buffer.from('oracle_wrapper'), oracleId.toArrayLike(Buffer, 'le', 8)], oracleProgramId);

    const [priceFeed] = PublicKey.findProgramAddressSync([Buffer.from('price'), oracleId.toArrayLike(Buffer, 'le', 8)], oracleProgramId);
    console.log('Oracle wrapper account [' + oracleWrapper + '] price feed [' + priceFeed + ']');

    // Derive necessary PDAs using the SDK's helper functions
    const [verifierAccount] = PublicKey.findProgramAddressSync([Buffer.from('verifier')], VERIFIER_PROGRAM_ID);

    const [configAccount] = PublicKey.findProgramAddressSync([new Uint8Array(signedReport.slice(0, 32))], VERIFIER_PROGRAM_ID);

    console.log('Prepare buffer');
    let reportBuffer = await snappy.compress(Uint8Array.from(hexStringToBytes(report.fullReport.slice(2))));

    console.log('Prepare calling on-chain progam');
    let preppedTx = oracleProgram.methods
      .updateChainlinkStreamCache(reportBuffer)
      .accounts({
        verifierAccount,
        accessController: scriptConfig.solanaAccessController,
        configAccount,
        verifierProgram: VERIFIER_PROGRAM_ID,
        wrapperConfig: oracleWrapper,
        priceFeed,
        payer: signer.publicKey,
      })
      .signers([signer]);

    console.log('Invoke RPC');
    await preppedTx.rpc();
    console.log('Done');
  } catch (error) {
    if (error instanceof Error) {
      console.error('Error:', error);
    } else {
      console.error('Unknown error:', error);
    }
    process.exit(1);
  }
}

main();
