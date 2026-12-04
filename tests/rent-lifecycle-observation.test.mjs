import test from "node:test";
import assert from "node:assert/strict";
import { buildRentLifecycleObservation } from "../rent-lifecycle-observation.mjs";

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function key(seed) {
  const bytes = Uint8Array.from({length:32},(_,i)=>(seed+i)&255);
  let n=0n; for(const b of bytes)n=n*256n+BigInt(b);
  let out=""; while(n>0n){out=alphabet[Number(n%58n)]+out;n/=58n;}
  for(const b of bytes){if(b!==0)break;out="1"+out;}
  return out;
}
const system="11111111111111111111111111111111";
const ataProgram="ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const tokenProgram="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
function fixture() {
  const payer=key(1), created=key(40), refund=key(80), wallet=key(120), mint=key(160);
  const keys=[payer,created,refund,wallet,mint];
  return {
    transactionAccountCount:keys.length,
    resolvedAccountKeys:keys,
    nativeBalanceDeltas:keys.map((pubkey,accountIndex)=>{
      const pre=[10000000,0,2000000,0,0][accountIndex];
      const post=[7990000,2039280,4039280,0,0][accountIndex];
      return {accountIndex,pubkey,preBalanceLamports:String(pre),postBalanceLamports:String(post),
        deltaLamports:String(post-pre)};
    }),
    nativeAccountCreationObservations:[{
      scope:"cpi",outerInstructionIndex:2,invocationIndex:0,parentProgramId:ataProgram,
      programId:system,instruction:"CreateAccount",payerPubkey:payer,newAccountPubkey:created,lamports:"2039280"
    }],
    associatedTokenAccountCreationObservations:[{
      scope:"outer",outerInstructionIndex:2,programId:ataProgram,instruction:"Create",
      funderPubkey:payer,associatedTokenAccountPubkey:created,walletPubkey:wallet,mintPubkey:mint
    }],
    tokenCloseObservations:[{
      scope:"outer",outerInstructionIndex:5,tokenProgramId:tokenProgram,instruction:"CloseAccount",
      closedTokenAccountPubkey:created,lamportDestinationPubkey:refund,closeAuthorityPubkey:wallet
    }]
  };
}

test("correlates ATA creation, System funding and a close refund to a distinct destination",()=>{
  const result=buildRentLifecycleObservation(fixture());
  assert.equal(result.status,"finalized-balance-and-instruction-observations-correlated");
  assert.equal(result.verified,false);
  assert.equal(result.rentLifecycleVerified,false);
  assert.equal(result.accountCreationCandidates[0].fundingResidualLamports,"0");
  assert.equal(result.accountCreationCandidates[0].linkedCloseDestinationPubkey,key(80));
  assert.equal(result.associatedTokenAccountCandidates[0].systemCreateAccountObserved,true);
  assert.equal(result.closeAccountCandidates[0].refundDestinationPubkey,key(80));
  assert.equal(result.closeAccountCandidates[0].refundDestinationMayDifferFromFunder,true);
  assert.equal(result.closeAccountCandidates[0].rentRefundVerified,false);
});

test("keeps ambiguous duplicate create/close matches unpaired",()=>{
  const value=fixture();
  value.nativeAccountCreationObservations.push({...value.nativeAccountCreationObservations[0],outerInstructionIndex:3});
  const result=buildRentLifecycleObservation(value);
  assert.equal(result.status,"finalized-balance-and-instruction-observations-correlated");
  assert.equal(result.accountCreationCandidates[0].matchingCloseObservationCount,1);
  assert.equal(result.accountCreationCandidates[0].linkedCloseDestinationPubkey,null);
  assert.equal(result.accountCreationCandidates[1].linkedCloseDestinationPubkey,null);
  assert.equal(result.closeAccountCandidates[0].matchingCreationObservationCount,2);
});

test("does not link close observations that precede or share the creation instruction index",()=>{
  for (const closeIndex of [1, 2]) {
    const value=fixture();
    value.tokenCloseObservations[0].outerInstructionIndex=closeIndex;
    const result=buildRentLifecycleObservation(value);
    assert.equal(result.status,"finalized-balance-and-instruction-observations-correlated");
    assert.equal(result.accountCreationCandidates[0].matchingCloseObservationCount,0);
    assert.equal(result.accountCreationCandidates[0].linkedCloseDestinationPubkey,null);
    assert.equal(result.closeAccountCandidates[0].matchingCreationObservationCount,0);
  }
});

test("rejects incomplete or reordered balance inventories",()=>{
  const value=fixture();
  value.nativeBalanceDeltas.reverse();
  assert.equal(buildRentLifecycleObservation(value).status,"rejected");
  assert.equal(buildRentLifecycleObservation({...fixture(),nativeBalanceDeltas:[]}).status,"rejected");
});

test("rejects inconsistent balance arithmetic and malformed instruction keys",()=>{
  const badBalance=fixture();
  badBalance.nativeBalanceDeltas[1].deltaLamports="1";
  assert.equal(buildRentLifecycleObservation(badBalance).status,"rejected");
  const badClose=fixture();
  badClose.tokenCloseObservations[0].lamportDestinationPubkey="not-a-key";
  assert.equal(buildRentLifecycleObservation(badClose).status,"rejected");
});

test("rejects accessor-backed and hostile proxy inputs without executing getters",()=>{
  const value=fixture(); let called=false;
  Object.defineProperty(value,"nativeBalanceDeltas",{enumerable:true,get(){called=true;throw new Error("getter");}});
  assert.equal(buildRentLifecycleObservation(value).status,"rejected");
  assert.equal(called,false);
  const hostile=new Proxy(fixture(),{ownKeys(){throw new Error("proxy trap");}});
  assert.equal(buildRentLifecycleObservation(hostile).status,"rejected");
});

test("rejects finalized native balances outside the Solana u64 range",()=>{
  const tooLargePre=fixture();
  tooLargePre.nativeBalanceDeltas[1].preBalanceLamports=((1n<<64n)).toString();
  tooLargePre.nativeBalanceDeltas[1].postBalanceLamports=((1n<<64n)).toString();
  tooLargePre.nativeBalanceDeltas[1].deltaLamports="0";
  assert.equal(buildRentLifecycleObservation(tooLargePre).status,"rejected");

  const tooLargePost=fixture();
  tooLargePost.nativeBalanceDeltas[1].postBalanceLamports=((1n<<64n)).toString();
  tooLargePost.nativeBalanceDeltas[1].deltaLamports=(
    (1n<<64n)-2039280n
  ).toString();
  assert.equal(buildRentLifecycleObservation(tooLargePost).status,"rejected");
});

test("rejects oversized numeric evidence before BigInt parsing",()=>{
  const oversizedBalance=fixture();
  oversizedBalance.nativeBalanceDeltas[1].preBalanceLamports="9".repeat(100000);
  assert.equal(buildRentLifecycleObservation(oversizedBalance).status,"rejected");

  const oversizedDelta=fixture();
  oversizedDelta.nativeBalanceDeltas[1].deltaLamports="9".repeat(100000);
  assert.equal(buildRentLifecycleObservation(oversizedDelta).status,"rejected");

  const oversizedCreation=fixture();
  oversizedCreation.nativeAccountCreationObservations[0].lamports="9".repeat(100000);
  assert.equal(buildRentLifecycleObservation(oversizedCreation).status,"rejected");
});

test("accepts both inclusive endpoints of the Solana u64 balance range",()=>{
  const maxU64=(1n<<64n)-1n;
  const value=fixture();
  value.nativeBalanceDeltas[1].preBalanceLamports="0";
  value.nativeBalanceDeltas[1].postBalanceLamports=maxU64.toString();
  value.nativeBalanceDeltas[1].deltaLamports=maxU64.toString();
  value.nativeBalanceDeltas[2].preBalanceLamports=maxU64.toString();
  value.nativeBalanceDeltas[2].postBalanceLamports="0";
  value.nativeBalanceDeltas[2].deltaLamports=(-maxU64).toString();
  assert.equal(
    buildRentLifecycleObservation(value).status,
    "finalized-balance-and-instruction-observations-correlated"
  );
});

test("rejects out-of-range funding and incomplete CPI ancestry",()=>{
  const tooLarge=fixture();
  tooLarge.nativeAccountCreationObservations[0].lamports=((1n<<64n)).toString();
  assert.equal(buildRentLifecycleObservation(tooLarge).status,"rejected");

  const missingParent=fixture();
  delete missingParent.nativeAccountCreationObservations[0].parentProgramId;
  assert.equal(buildRentLifecycleObservation(missingParent).status,"rejected");

  const unknownTokenProgram=fixture();
  unknownTokenProgram.tokenCloseObservations[0].tokenProgramId=key(200);
  assert.equal(buildRentLifecycleObservation(unknownTokenProgram).status,"rejected");
});
