import test from "node:test";
import assert from "node:assert/strict";
import {
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction
} from "@solana/web3.js";
import { inspectSolanaTransaction } from "../solana-sdk-transaction-inspector.js";
import {
  inspectBoundJupiterRuntimeCpiFrames
} from "../solana-jupiter-inner-instruction-evidence.js";
import { PINNED_AGAVE_RUNTIME_COMMIT } from "../solana-runtime-cpi-trace-evidence.js";

const jupiter = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const raydiumClmm = new PublicKey("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const source = new PublicKey("So11111111111111111111111111111111111111112");
const destination = new PublicKey("SysvarRent111111111111111111111111111111111");
const mint = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const blockhash = "11111111111111111111111111111111";
const genesisHash = "11111111111111111111111111111111";
const raydiumClmmSwapDiscriminator = [248, 198, 158, 145, 225, 117, 135, 200];

async function fixture() {
  const payer = await Keypair.generate();
  const accounts = [
    tokenProgram, payer.publicKey, source, destination, jupiter,
    mint, jupiter, new PublicKey("SysvarRent111111111111111111111111111111111"),
    jupiter, raydiumClmm
  ];
  const data = Buffer.alloc(35);
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(data, 0);
  data.writeUInt32LE(1, 8);
  data.writeUInt8(26, 12); // Raydium CLMM route-hop variant
  data.writeUInt8(100, 13);
  data.writeUInt8(0, 14);
  data.writeUInt8(1, 15);
  data.writeBigUInt64LE(123456n, 16);
  data.writeBigUInt64LE(120000n, 24);
  data.writeUInt16LE(50, 32);
  data.writeUInt8(0, 34);
  const instruction = new TransactionInstruction({
    programId: jupiter,
    keys: accounts.map((pubkey, index) => ({
      pubkey,
      isSigner: index === 1,
      isWritable: true
    })),
    data
  });
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: [instruction]
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);
  await transaction.sign([payer]);
  const transactionBase64 = Buffer.from(transaction.serialize()).toString("base64");
  const decoded = await inspectSolanaTransaction({ transactionBase64 });
  const routePlanEvidence = decoded.instructions[0].routePlanEvidence;
  assert.ok(routePlanEvidence);
  assert.deepEqual(routePlanEvidence.routeHops[0].programAccountIndexes, [9]);

  const outer = decoded.instructions[0];
  const outerInstructionAccountIndexes = outer.accountMetas.map(item => item.transactionAccountIndex);
  const outerInstructionAccountPrivileges = outer.accountMetas.map(item => ({
    transactionAccountIndex: item.transactionAccountIndex,
    pubkey: item.pubkey,
    isSigner: item.isSigner,
    isWritable: item.isWritable
  }));
  const expected = {
    genesisHash,
    signature: decoded.transactionSignature,
    slot: 123,
    blockhash,
    transactionIndex: 2,
    outerInstructionIndex: 0,
    transactionAccountKeys: decoded.accountKeys,
    outerInstructionProgramId: outer.programId,
    outerInstructionDataBase64: outer.dataBase64,
    outerInstructionAccountIndexes,
    outerInstructionAccountPrivileges
  };
  const cpiAccountPositions = [1, 7, 2, 3, 5, 6, 8, 0, 4, 9];
  const cpiAccounts = cpiAccountPositions.map(position => {
    const meta = outer.accountMetas[position];
    return {
      transactionAccountIndex: meta.transactionAccountIndex,
      pubkey: meta.pubkey,
      isSigner: meta.isSigner,
      isWritable: meta.isWritable
    };
  });
  const artifact = {
    schemaVersion: 1,
    evidenceClass: "agave-runtime-trace-untrusted",
    cluster: { genesisHash },
    transaction: {
      signature: decoded.transactionSignature,
      slot: expected.slot,
      blockhash,
      transactionIndex: expected.transactionIndex
    },
    runtime: { name: "agave", commit: PINNED_AGAVE_RUNTIME_COMMIT },
    capture: {
      complete: true,
      frames: [
        {
          traceIndex: 0,
          callerTraceIndex: null,
          topLevelInstructionIndex: 0,
          stackHeight: 1,
          programId: outer.programId,
          instructionDataBase64: outer.dataBase64,
          accounts: outerInstructionAccountPrivileges
        },
        {
          traceIndex: 1,
          callerTraceIndex: 0,
          topLevelInstructionIndex: 0,
          stackHeight: 2,
          programId: raydiumClmm.toBase58(),
          instructionDataBase64: Buffer.from(raydiumClmmSwapDiscriminator).toString("base64"),
          accounts: cpiAccounts
        },
        {
          traceIndex: 2,
          callerTraceIndex: 1,
          topLevelInstructionIndex: 0,
          stackHeight: 3,
          programId: tokenProgram.toBase58(),
          instructionDataBase64: "AQID",
          accounts: [{
            transactionAccountIndex: cpiAccounts[0].transactionAccountIndex,
            pubkey: cpiAccounts[0].pubkey,
            isSigner: false,
            isWritable: false
          }]
        }
      ]
    }
  };
  return { artifact, expected, routePlanEvidence };
}

test("binds the exact Jupiter route hop to its direct runtime CPI and maps a pinned AMM account group as untrusted candidates", async () => {
  const value = await fixture();
  const result = inspectBoundJupiterRuntimeCpiFrames(value);
  assert.equal(result.ok, true);
  assert.equal(result.status, "route-plan-bound-runtime-cpi-candidates-untrusted");
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].hopIndex, 0);
  assert.equal(result.matches[0].programId, raydiumClmm.toBase58());
  assert.equal(result.matches[0].status, "ordered-direct-runtime-cpi-candidate-only");
  assert.equal(result.matches[0].accountGroupEvidence.status, "pinned-layout-positional-match-unreconciled");
  assert.equal(result.matches[0].accountGroupEvidence.accountRoles.length, 10);
  assert.equal(result.matches[0].accountGroupEvidence.accountRoles[0].role, "payer");
  assert.equal(result.matches[0].accountGroupEvidence.accountRoles[0].privilegeEvidence, "untrusted-runtime-observation");
  assert.equal(result.matches[0].accountGroupEvidence.privilegeVerification, "untrusted-runtime-observation-not-verified");
  assert.equal(result.privilegeTransitionAnalysis, "classified-untrusted-observations");
  assert.equal(result.matches[0].privilegeTransitions.length, 10);
  assert.equal(result.matches[0].privilegeTransitions[0].signerTransition, "inherited-signer-observation");
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.providerCompletenessVerified, false);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.writablePrivilegesVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("fails closed when route evidence, transaction identity, CPI parent, or hop program mapping is detached", async () => {
  const original = await fixture();
  const forged = inspectBoundJupiterRuntimeCpiFrames({
    ...original,
    routePlanEvidence: { ...original.routePlanEvidence }
  });
  assert.equal(forged.ok, false);

  const wrongSignature = await fixture();
  wrongSignature.expected = { ...wrongSignature.expected, signature: "2".repeat(88) };
  assert.equal(inspectBoundJupiterRuntimeCpiFrames(wrongSignature).ok, false);

  const wrongParent = await fixture();
  wrongParent.artifact.capture.frames[1].callerTraceIndex = null;
  assert.equal(inspectBoundJupiterRuntimeCpiFrames(wrongParent).ok, false);

  const wrongProgram = await fixture();
  wrongProgram.artifact.capture.frames[1].programId = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
  assert.equal(inspectBoundJupiterRuntimeCpiFrames(wrongProgram).ok, false);
});
