import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import e from "../raydium-clmm-evidence.js";
import manifest from "../program-manifest.js";
const A="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function enc(b){let z=0;while(z<b.length&&!b[z])z++;let n=0n;for(const x of b)n=n*256n+BigInt(x);let s="";while(n){s=A[Number(n%58n)]+s;n/=58n;}return "1".repeat(z)+s;}
function dec(s){let n=0n;for(const c of s)n=n*58n+BigInt(A.indexOf(c));let h=n.toString(16);if(h.length%2)h="0"+h;const a=h==="00"?[]:h.match(/.{2}/g).map(x=>parseInt(x,16));let z=0;while(s[z]==="1")z++;const b=new Uint8Array(z+a.length);b.set(a,z);return b;}
const P=(1n<<255n)-19n,mod=n=>(n%P+P)%P;function pow(a,x){let r=1n;a=mod(a);while(x){if(x&1n)r=mod(r*a);a=mod(a*a);x>>=1n;}return r;}
const D=mod(-121665n*pow(121666n,P-2n)),SM=pow(2n,(P-1n)/4n);
function onCurve(b){const c=Uint8Array.from(b),s=c[31]>>>7;c[31]&=127;let y=0n;for(let i=31;i>=0;i--)y=(y<<8n)|BigInt(c[i]);if(y>=P)return false;const y2=mod(y*y),x2=mod((y2-1n)*pow(D*y2+1n,P-2n));let x=pow(x2,(P+3n)/8n);if(mod(x*x-x2))x=mod(x*SM);return mod(x*x-x2)===0n&&!(x===0n&&s===1);}
async function pda(seeds){for(let bump=255;bump>=0;bump--){const data=Buffer.concat([...seeds.map(s=>Buffer.from(s)),Buffer.from([bump]),Buffer.from(dec(e.RAYDIUM_CLMM_PROGRAM_ID)),Buffer.from("ProgramDerivedAddress")]);const h=crypto.createHash("sha256").update(data).digest();if(!onCurve(h))return{key:enc(h),bump};}throw Error("PDA");}
const k=s=>enc(crypto.createHash("sha256").update(s).digest()),acct=(owner,b)=>({owner,executable:false,lamports:1000000,data:[Buffer.from(b).toString("base64"),"base64"]}),put=(b,o,k)=>b.set(dec(k),o);
async function fixture(seedIndex=Buffer.from([0,0])){
 const sorted=[k("mint0"),k("mint1")].sort((a,b)=>Buffer.compare(Buffer.from(dec(a)),Buffer.from(dec(b)))),configIndex=11,configPda=await pda([Buffer.from("amm_config"),Buffer.from([configIndex>>>8,configIndex&255])]),cfg=configPda.key,m0=sorted[0],m1=sorted[1];
 const poolSeeds=[Buffer.from("pool"),Buffer.from(dec(cfg)),Buffer.from(dec(m0)),Buffer.from(dec(m1))];
 if(seedIndex[0]!==0||seedIndex[1]!==0)poolSeeds.push(seedIndex);
 const pp=await pda(poolSeeds),pool=pp.key;
 const v0=(await pda([Buffer.from("pool_vault"),Buffer.from(dec(pool)),Buffer.from(dec(m0))])).key,v1=(await pda([Buffer.from("pool_vault"),Buffer.from(dec(pool)),Buffer.from(dec(m1))])).key;
 const p=new Uint8Array(e.POOL_LEN);p.set(Buffer.from("f7ede3f5d7c3de46","hex"));p[8]=pp.bump;p.set(seedIndex,391);put(p,9,cfg);put(p,41,k("creator"));put(p,73,m0);put(p,105,m1);put(p,137,v0);put(p,169,v1);p[233]=9;p[234]=6;
 const c=new Uint8Array(e.CONFIG_LEN);c.set(Buffer.from("daf42168cbcb2b6f","hex"));c[8]=configPda.bump;new DataView(c.buffer).setUint16(9,configIndex,true);
 const a=new Uint8Array(82),b=new Uint8Array(82);a[45]=b[45]=1;a[44]=9;b[44]=6;
 const x=new Uint8Array(165),y=new Uint8Array(165);put(x,0,m0);put(x,32,pool);x[108]=1;put(y,0,m1);put(y,32,pool);y[108]=1;
 const vals=[acct(e.RAYDIUM_CLMM_PROGRAM_ID,p),acct(e.RAYDIUM_CLMM_PROGRAM_ID,c),acct(e.TOKEN_PROGRAM_ID,a),acct(e.TOKEN_PROGRAM_ID,b),acct(e.TOKEN_PROGRAM_ID,x),acct(e.TOKEN_PROGRAM_ID,y)];
 return{poolAddress:pool,vals,expectedVault0:v0,expectedVault1:v1,rpcRequest:async method=>method==="getAccountInfo"?{result:{context:{slot:20},value:vals[0]}}:{result:{context:{slot:21},value:vals}}};
}
test("validates Raydium CLMM pool PDA, layout, mints, vault PDAs and pool authority",async()=>{const f=await fixture(),r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,true,r.reason);assert.equal(r.poolPdaVerified,true);assert.equal(r.vaultRelationshipVerified,true);assert.equal(r.vaultAuthorityDerived,true);assert.equal(r.configPdaVerified,true);assert.equal(r.configIndex,11);assert.equal(r.deployedProgramSourceEquivalenceVerified,true);assert.equal(r.sourceEquivalenceEvidence.runId,50757285880);assert.equal(r.sourceEquivalenceEvidence.sourceCommit,e.SOURCE_COMMIT);assert.equal(r.poolIdentityVerified,false);assert.equal(r.executionApproval,"BLOCKED");});
test("rejects wrong pool program owner",async()=>{const f=await fixture();f.vals[0].owner=e.TOKEN_PROGRAM_ID;const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);assert.match(r.reason,/owner or metadata invalid/);});
test("rejects wrong Anchor discriminator",async()=>{const f=await fixture();const b=Buffer.from(f.vals[0].data[0],"base64");b[0]^=1;f.vals[0]=acct(e.RAYDIUM_CLMM_PROGRAM_ID,b);const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);assert.match(r.reason,/discriminator mismatch/);});
test("rejects AmmConfig when stored index does not derive its address",async()=>{const f=await fixture(),b=Buffer.from(f.vals[1].data[0],"base64");b.writeUInt16LE(12,9);f.vals[1]=acct(e.RAYDIUM_CLMM_PROGRAM_ID,b);const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);assert.match(r.reason,/AmmConfig PDA or stored bump\/index mismatch/);});
test("rejects AmmConfig when stored bump does not match the derived PDA",async()=>{const f=await fixture(),b=Buffer.from(f.vals[1].data[0],"base64");b[8]^=1;f.vals[1]=acct(e.RAYDIUM_CLMM_PROGRAM_ID,b);const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);assert.match(r.reason,/AmmConfig PDA or stored bump\/index mismatch/);});
test("rejects mismatched vault mint and authority",async()=>{for(const offset of [0,32]){const f=await fixture(),b=Buffer.from(f.vals[4].data[0],"base64");b[offset]^=1;f.vals[4]=acct(e.TOKEN_PROGRAM_ID,b);const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);assert.match(r.reason,offset===0?/mint mismatch/:/authority mismatch/);}});
test("rejects Raydium pool vaults with a configured close authority",async()=>{
 const f=await fixture(),b=Buffer.from(f.vals[4].data[0],"base64");
 b.writeUInt32LE(1,129);
 f.vals[4]=acct(e.TOKEN_PROGRAM_ID,b);
 const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});
 assert.equal(r.ok,false);
 assert.match(r.reason,/close-authority token account unsupported/);
});
test("rejects Raydium pool vaults with a configured delegate",async()=>{
 const f=await fixture(),b=Buffer.from(f.vals[4].data[0],"base64");
 b.writeUInt32LE(1,72);
 f.vals[4]=acct(e.TOKEN_PROGRAM_ID,b);
 const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});
 assert.equal(r.ok,false);
 assert.match(r.reason,/delegated token account unsupported/);
});
test("rejects unsupported Token-2022 vault and malformed RPC input without throwing",async()=>{const f=await fixture();f.vals[4].owner="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";let r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:"bad",rpcRequest:async()=>({})});assert.equal(r.ok,false);});
test("rejects caller-forged Jupiter route bindings",async()=>{const r=await e.verifyRaydiumClmmRouteHopEvidence({routeBinding:{ok:true,boundHops:[{protocolVariant:"RaydiumClmm",poolCpiProgramId:e.RAYDIUM_CLMM_PROGRAM_ID,poolCpiAssociationVerified:true,poolCpiInvocationCount:1,poolAddress:"11111111111111111111111111111111"}]},hopIndex:0,rpcRequest:async()=>({})});assert.equal(r.ok,false);assert.equal(r.routeHopBound,false);assert.equal(r.executionApproval,"BLOCKED");});
test("validates pool_vault seeds for pools with a nonzero little-endian seed_index",async()=>{const f=await fixture(Buffer.from([7,0])),r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,true,r.reason);assert.equal(r.poolPdaVerified,true);assert.equal(r.vaultRelationshipVerified,true);assert.equal(r.vaultAuthorityDerived,true);assert.equal(r.vault0,f.expectedVault0);assert.equal(r.vault1,f.expectedVault1);});

test("accepts base-layout Token-2022 mint and matching vault accounts",async()=>{const f=await fixture(),owner=e.TOKEN_2022_PROGRAM_ID;for(const i of [2,3,4,5])f.vals[i].owner=owner;const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,true,r.reason);assert.equal(r.vaultRelationshipVerified,true);assert.equal(r.vaultAuthorityDerived,true);});
test("rejects a Token-2022 mint paired with a classic-token vault",async()=>{const f=await fixture();f.vals[2].owner=e.TOKEN_2022_PROGRAM_ID;const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);assert.match(r.reason,/account owner or metadata invalid/);});
test("rejects extended Token-2022 mint layouts until extensions are explicitly parsed",async()=>{const f=await fixture();const b=Buffer.from(f.vals[2].data[0],"base64");f.vals[2]={...acct(e.TOKEN_2022_PROGRAM_ID,Buffer.concat([b,Buffer.from([1,2,3])]))};const r=await e.verifyRaydiumClmmPoolEvidence({poolAddress:f.poolAddress,rpcRequest:f.rpcRequest});assert.equal(r.ok,false);assert.match(r.reason,/account length unsupported/);});


test("manifest records limited Token-2022 support without granting execution approval",()=>{const entry=manifest.getProgramEntry(e.RAYDIUM_CLMM_PROGRAM_ID);assert.equal(entry.token2022BaseLayoutSupported,true);assert.equal(entry.token2022ExtensionsSupported,false);assert.equal(entry.executionApproved,false);assert.equal(entry.deployedProgramSourceEquivalenceVerified,true);assert.equal(entry.sourceEquivalenceEvidence.result,"PASS");assert.equal(entry.poolIdentityVerified,false);const token2022=manifest.getProgramEntry(e.TOKEN_2022_PROGRAM_ID);assert.equal(token2022.name,"Token-2022 Program");assert.equal(token2022.baseLayoutSupported,true);assert.deepEqual(token2022.supportedExtensions,["TransferFeeConfig","TransferFeeAmount", "ImmutableOwner", "self-referential MetadataPointer+TokenMetadata"]);assert.deepEqual(token2022.unsupportedExtensions,["external-or-unpaired-metadata", "unknown-or-unimplemented"]);assert.equal(token2022.executionApproved,false);assert.equal(manifest.getProgramEntry(manifest.PROGRAM_IDS.classicToken).executionApproved,false);assert.equal(manifest.getProgramManifest().executionApprovalGranted,false);assert.equal(manifest.getProgramManifest().status,"BLOCKED_REVIEW_REQUIRED");});
