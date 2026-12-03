import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { inspectAuthenticatedHistoricalSplTokenAccountEvidence } from "../authenticated-historical-spl-token-account-observation.mjs";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let result = "";
  while (value > 0n) { result = ALPHABET[Number(value % 58n)] + result; value /= 58n; }
  for (const byte of bytes) { if (byte !== 0) break; result = "1" + result; }
  return result;
}
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
const privateKey = new Uint8Array(32).fill(53);
const operatorKey = encodeBase58(ed25519.getPublicKey(privateKey));
const rootHash = encodeBase58(new Uint8Array(32).fill(61));
const txBlockhash = encodeBase58(new Uint8Array(32).fill(62));
const rootedTipHash = encodeBase58(new Uint8Array(32).fill(63));
const txSignature = encodeBase58(new Uint8Array(64).fill(64));
const source = encodeBase58(Uint8Array.from({length:32},(_,i)=>i+1));
const destination = encodeBase58(Uint8Array.from({length:32},(_,i)=>255-i));
const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const previousDigest = "b".repeat(64);

function tokenState(amount, ownerSeed = 70) {
  const bytes = Buffer.alloc(165);
  Uint8Array.from({length:32},(_,i)=>i+1).forEach((v,i)=>bytes[i]=v);
  Uint8Array.from({length:32},(_,i)=>(ownerSeed+i)&255).forEach((v,i)=>bytes[32+i]=v);
  bytes.writeBigUInt64LE(BigInt(amount),64);
  bytes[108]=1;
  const dataHex=bytes.toString("hex");
  return {ownerProgramId:tokenProgram,lamports:2039280,executable:false,rentEpoch:0,dataHex,
    sha256:createHash("sha256").update(bytes).digest("hex")};
}
function makeEvidence() {
  const pre=tokenState(10), written=tokenState(15), post=tokenState(15);
  return {
    schema:"solana-historical-token-account-state-evidence/v1",
    transaction:{signature:txSignature,slot:101,transactionIndex:4,blockhash:txBlockhash},
    capture:{providerId:"geyser-provider-a",streamId:"geyser-stream-a",
      startupSnapshotComplete:true,accountUpdatesComplete:true,transactionNotificationsComplete:true,
      rootedSlot:105,rootedBlockhash:rootedTipHash,gaps:[]},
    accounts:[
      {pubkey:source,preState:pre,writes:[{slot:101,transactionSignature:txSignature,
        transactionIndex:4,writeVersion:8,state:written}],postState:post},
      {pubkey:destination,preState:tokenState(20,90),writes:[],postState:tokenState(20,90)}
    ]
  };
}
function makeManifest() {
  const payload={schema:"solana-historical-capture-manifest/v1",operatorPublicKey:operatorKey,
    streamId:"geyser-stream-a",sequenceStart:7,sequenceEnd:8,eventCount:2,eventRangeDigest:"a".repeat(64),
    previousManifestSha256:previousDigest,
    transaction:{signature:txSignature,slot:101,transactionIndex:4,blockhash:txBlockhash},
    coverage:{startupSnapshotComplete:true,accountUpdatesComplete:true,transactionNotificationsComplete:true,gaps:[]},
    rootedChain:[
      {slot:101,blockhash:txBlockhash,parentSlot:100,parentBlockhash:rootHash},
      {slot:105,blockhash:rootedTipHash,parentSlot:101,parentBlockhash:txBlockhash}
    ]};
  return {payload,signature:encodeBase58(ed25519.sign(new TextEncoder().encode(canonicalJson(payload)),privateKey))};
}
function makeTrust() {
  return {pinnedOperatorPublicKey:operatorKey,expectedStreamId:"geyser-stream-a",
    expectedNextSequence:7,expectedPreviousManifestSha256:previousDigest,
    rootAnchor:{slot:100,blockhash:rootHash}};
}

test("composes signed capture attestation with decoded token account pre/write/post observations", () => {
  const result=inspectAuthenticatedHistoricalSplTokenAccountEvidence(
    makeEvidence(),makeManifest(),makeTrust(),
    {signature:txSignature,slot:101,transactionIndex:4});
  assert.equal(result.status,"signed-operator-attestation-with-decoded-token-account-observations");
  assert.equal(result.operatorAttestationAuthenticated,true);
  assert.equal(result.structuralValidation,true);
  assert.equal(result.verified,false);
  assert.equal(result.historicalAccountStateVerified,false);
  assert.equal(result.accounts.length,2);
  assert.equal(result.accounts[0].preState.amount,"10");
  assert.equal(result.accounts[0].writes[0].state.amount,"15");
  assert.equal(result.accounts[0].postState.amount,"15");
  assert.equal(result.accounts[0].accountPubkey,source);
  assert.ok(Object.isFrozen(result.accounts[0].writes));
});

test("fails closed when any captured account state is not a supported classic SPL layout", () => {
  const evidence=makeEvidence();
  evidence.accounts[1].postState.dataHex="01020304";
  evidence.accounts[1].postState.sha256=createHash("sha256").update(Buffer.from("01020304","hex")).digest("hex");
  const result=inspectAuthenticatedHistoricalSplTokenAccountEvidence(evidence,makeManifest(),makeTrust());
  assert.equal(result.status,"rejected");
  assert.equal(result.verified,false);
  assert.equal(result.historicalAccountStateVerified,false);
});

test("fails closed for unpinned capture signer", () => {
  const trust=makeTrust();
  trust.pinnedOperatorPublicKey=encodeBase58(new Uint8Array(32).fill(99));
  const result=inspectAuthenticatedHistoricalSplTokenAccountEvidence(makeEvidence(),makeManifest(),trust);
  assert.equal(result.status,"rejected");
  assert.equal(result.operatorAttestationAuthenticated,false);
  assert.equal(result.rootedSlotContinuityVerified,false);
  assert.equal(result.structuralValidation,false);
  assert.equal(result.verified,false);
});

test("rejects hostile accessors without invoking getters", () => {
  const evidence=makeEvidence();
  let invoked=false;
  Object.defineProperty(evidence,"accounts",{enumerable:true,get(){invoked=true;throw new Error("getter");}});
  const result=inspectAuthenticatedHistoricalSplTokenAccountEvidence(evidence,makeManifest(),makeTrust());
  assert.equal(result.status,"rejected");
  assert.equal(invoked,false);
});


test("rejects aggregate oversized string evidence before decoding", () => {
  const evidence = makeEvidence();
  evidence.capture.providerId = "x".repeat(4 * 1024 * 1024 + 1);
  const result = inspectAuthenticatedHistoricalSplTokenAccountEvidence(
    evidence, makeManifest(), makeTrust()
  );
  assert.equal(result.status, "rejected");
  assert.equal(result.verified, false);
  assert.equal(result.historicalAccountStateVerified, false);
  assert.match(result.reason, /snapshot limit exceeded|string data exceeds size limit/);
});
