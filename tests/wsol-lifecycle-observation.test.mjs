import test from "node:test";
import assert from "node:assert/strict";
import { buildWsolLifecycleObservation } from "../wsol-lifecycle-observation.mjs";

const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function key(seed){
  const bytes=Uint8Array.from({length:32},(_,i)=>(seed+i)&255);
  let n=0n;for(const b of bytes)n=n*256n+BigInt(b);
  let out="";while(n>0n){out=alphabet[Number(n%58n)]+out;n/=58n;}
  for(const b of bytes){if(b!==0)break;out="1"+out;}return out;
}
const WSOL="So11111111111111111111111111111111111111112";
const SPL="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
function fixture(){
  const payer=key(1),account=key(40),destination=key(80);
  const keys=[payer,account,destination];
  return {
    transactionSignature:"1".repeat(64),expectedTransactionSignature:"1".repeat(64),
    transactionSlot:900,expectedTransactionSlot:900,
    transactionSignature:"1".repeat(64),expectedTransactionSignature:"1".repeat(64),
    transactionSlot:900,expectedTransactionSlot:900,
    transactionAccountCount:3,resolvedAccountKeys:keys,
    nativeBalanceDeltas:[
      {accountIndex:0,pubkey:payer,preBalanceLamports:"10000000",postBalanceLamports:"7980000",deltaLamports:"-2020000"},
      {accountIndex:1,pubkey:account,preBalanceLamports:"890880",postBalanceLamports:"2890880",deltaLamports:"2000000"},
      {accountIndex:2,pubkey:destination,preBalanceLamports:"0",postBalanceLamports:"0",deltaLamports:"0"}
    ],
    historicalTokenAccounts:[{
      accountPubkey:account,
      preState:{status:"decoded-observation-not-authenticated",verified:false,ownerProgramId:SPL,
        lamports:"890880",mint:WSOL,tokenOwner:payer,amount:"0",isNativeReserveLamports:"890880"},
      postState:{status:"decoded-observation-not-authenticated",verified:false,ownerProgramId:SPL,
        lamports:"2890880",mint:WSOL,tokenOwner:payer,amount:"2000000",isNativeReserveLamports:"890880"}
    }],
    syncNativeObservations:[{scope:"cpi",outerInstructionIndex:1,invocationIndex:0,parentProgramId:key(120),
      tokenProgramId:SPL,instruction:"SyncNative",tokenAccountPubkey:account}],
    tokenTransferObservations:[{scope:"inner",outerInstructionIndex:1,programId:SPL,accountPubkeys:[account,key(160)]}],
    nativeTransferObservations:[{scope:"cpi",outerInstructionIndex:1,invocationIndex:0,parentProgramId:key(120),
      sourcePubkey:payer,destinationPubkey:account,lamports:"2000000"}],
    tokenCloseObservations:[]
  };
}

test("correlates native-mint account backing, SyncNative, and transfer observations without verification claims",()=>{
  const result=buildWsolLifecycleObservation(fixture());
  assert.equal(result.status,"wsol-native-mint-and-balance-observations-correlated");
  assert.equal(result.verified,false);
  assert.equal(result.wrappedSolLifecycleVerified,false);
  const account=result.wsolAccountCandidates[0];
  assert.equal(account.nativeMintObserved,true);
  assert.equal(account.preBackingConsistentObserved,true);
  assert.equal(account.postBackingConsistentObserved,true);
  assert.equal(account.nativeMovementResidualLamports,"0");
  assert.equal(account.syncNativeObservationCount,1);
  assert.equal(account.tokenTransferObservationCount,1);
  assert.equal(account.nativeTransferObservationCount,1);
});

test("retains close refund destination independently of the original funder",()=>{
  const value=fixture(), destination=key(80);
  value.tokenCloseObservations=[{scope:"outer",outerInstructionIndex:2,tokenProgramId:SPL,
    instruction:"CloseAccount",closedTokenAccountPubkey:key(40),lamportDestinationPubkey:destination}];
  const result=buildWsolLifecycleObservation(value);
  assert.deepEqual(result.wsolAccountCandidates[0].closeRefundDestinations,[destination]);
});

test("rejects nonmatching transaction balance inventory and malformed observations",()=>{
  const mismatch=fixture();mismatch.nativeBalanceDeltas[1].postBalanceLamports="1";
  assert.equal(buildWsolLifecycleObservation(mismatch).status,"rejected");
  const bad=fixture();bad.syncNativeObservations[0].tokenAccountPubkey="bad";
  assert.equal(buildWsolLifecycleObservation(bad).status,"rejected");
  const wrongMint=fixture();wrongMint.historicalTokenAccounts[0].preState.mint=key(200);
  wrongMint.historicalTokenAccounts[0].postState.mint=key(200);
  assert.equal(buildWsolLifecycleObservation(wrongMint).wsolAccountCandidateCount,0);
});

test("rejects hostile accessor and proxy evidence without executing getters",()=>{
  const value=fixture();let called=false;
  Object.defineProperty(value,"historicalTokenAccounts",{enumerable:true,get(){called=true;throw new Error("getter");}});
  assert.equal(buildWsolLifecycleObservation(value).status,"rejected");
  assert.equal(called,false);
  const hostile=new Proxy(fixture(),{ownKeys(){throw new Error("proxy trap");}});
  assert.equal(buildWsolLifecycleObservation(hostile).status,"rejected");
});

test("rejects oversized numeric evidence before BigInt parsing",()=>{
  const oversizedBalance=fixture();
  oversizedBalance.nativeBalanceDeltas[1].preBalanceLamports="9".repeat(100000);
  assert.equal(buildWsolLifecycleObservation(oversizedBalance).status,"rejected");

  const oversizedDelta=fixture();
  oversizedDelta.nativeBalanceDeltas[1].deltaLamports="9".repeat(100000);
  assert.equal(buildWsolLifecycleObservation(oversizedDelta).status,"rejected");

  const oversizedHistorical=fixture();
  oversizedHistorical.historicalTokenAccounts[0].preState.amount="9".repeat(100000);
  assert.equal(buildWsolLifecycleObservation(oversizedHistorical).status,"rejected");

  const oversizedTransfer=fixture();
  oversizedTransfer.nativeTransferObservations[0].lamports="9".repeat(100000);
  assert.equal(buildWsolLifecycleObservation(oversizedTransfer).status,"rejected");
});

test("rejects Token-2022 account bytes masquerading as classic decoded account state",()=>{
  const value=fixture();
  value.historicalTokenAccounts[0].preState.ownerProgramId="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  value.historicalTokenAccounts[0].postState.ownerProgramId=value.historicalTokenAccounts[0].preState.ownerProgramId;
  assert.equal(buildWsolLifecycleObservation(value).status,"rejected");
});

test("allows a structurally observed full-drain native movement without inventing a lamport amount",()=>{
  const value=fixture();
  value.nativeTransferObservations.push({scope:"cpi",outerInstructionIndex:2,invocationIndex:1,parentProgramId:key(120),
    sourcePubkey:key(180),destinationPubkey:key(200),lamports:null,amountSemantics:"source-account-full-drain"});
  assert.equal(buildWsolLifecycleObservation(value).status,"wsol-native-mint-and-balance-observations-correlated");
});

test("binds historical observations to the exact expected transaction signature and slot",()=>{
  const wrongSignature=fixture();wrongSignature.transactionSignature="1".repeat(63)+"2";
  assert.equal(buildWsolLifecycleObservation(wrongSignature).status,"rejected");
  const wrongSlot=fixture();wrongSlot.expectedTransactionSlot=901;
  assert.equal(buildWsolLifecycleObservation(wrongSlot).status,"rejected");
});

test("does not count Token-2022 instruction observations as classic SPL WSOL lifecycle events",()=>{
  const value=fixture();
  value.syncNativeObservations.push({...value.syncNativeObservations[0],
    tokenProgramId:"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"});
  value.tokenTransferObservations.push({...value.tokenTransferObservations[0],
    programId:"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"});
  const account=buildWsolLifecycleObservation(value).wsolAccountCandidates[0];
  assert.equal(account.syncNativeObservationCount,1);
  assert.equal(account.tokenTransferObservationCount,1);
});

test("rejects historical WSOL account snapshots not present in the transaction account-key inventory",()=>{
  const value=fixture();
  value.historicalTokenAccounts[0].accountPubkey=key(220);
  assert.equal(buildWsolLifecycleObservation(value).status,"rejected");
});

test("exposes the exact resolved transaction account index for each WSOL candidate",()=>{
  const result=buildWsolLifecycleObservation(fixture());
  assert.equal(result.wsolAccountCandidates[0].transactionAccountIndex,1);
  assert.equal(result.wsolAccountCandidates[0].transactionAccountKeyBound,true);
  assert.equal(result.wsolAccountCandidates[0].finalizedNativeBalanceRowPresent,true);
  assert.equal(
    result.wsolAccountCandidates[0].accountNativeLamportsDelta,
    "2000000"
  );
});
