import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { verifyRaydiumCpmmRawAccountEvidence, RAYDIUM_CPMM_PROGRAM_ID, POOL_STATE_LEN, AMM_CONFIG_LEN } = require("../raydium-cpmm-account-evidence.js");
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function key(n) {
  const bytes = Buffer.alloc(32); bytes[31] = n;
  let value = BigInt("0x" + bytes.toString("hex")), out = "";
  while (value > 0n) { const r = Number(value % 58n); value /= 58n; out = B58[r] + out; }
  let zeros = 0; while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}
function discriminator(name) { return createHash("sha256").update("account:" + name).digest().subarray(0, 8); }
function account(bytes) { return { owner: RAYDIUM_CPMM_PROGRAM_ID, executable: false, lamports: 1, data: [bytes.toString("base64"), "base64"] }; }
function fixture() {
  const keys = Array.from({length: 11}, (_, i) => key(i + 1));
  const [poolAddress, ammConfigAddress, poolCreator, token0Vault, token1Vault, lpMint, token0Mint, token1Mint, token0Program, token1Program, observation] = keys;
  const pool = Buffer.alloc(POOL_STATE_LEN); discriminator("PoolState").copy(pool);
  [ammConfigAddress,poolCreator,token0Vault,token1Vault,lpMint,token0Mint,token1Mint,token0Program,token1Program,observation].forEach((v,i)=>Buffer.from(decodeKey(v)).copy(pool,8+i*32));
  pool[328]=253; pool[329]=0; pool[330]=9; pool[331]=6; pool[332]=6; pool[389]=0; pool[390]=1;
  const config=Buffer.alloc(AMM_CONFIG_LEN); discriminator("AmmConfig").copy(config); config[8]=254; config[9]=0; config.writeUInt16LE(11,10);
  const expected={ammConfig:ammConfigAddress,poolCreator,token0Vault,token1Vault,lpMint,token0Mint,token1Mint,token0Program,token1Program,observation};
  return {input:{poolAddress,ammConfigAddress,poolAccountInfo:account(pool),ammConfigAccountInfo:account(config),expected},pool,config};
}
function decodeKey(s) {
  let n=0n; for(const c of s) n=n*58n+BigInt(B58.indexOf(c));
  let hex=n.toString(16); if(hex.length%2) hex="0"+hex;
  const body=hex==="00"?Buffer.alloc(0):Buffer.from(hex,"hex");
  let zeros=0; while(zeros<s.length&&s[zeros]==="1") zeros++;
  return Buffer.concat([Buffer.alloc(zeros),body]).subarray(-32);
}
test("Raydium CPMM raw PoolState and AmmConfig layouts validate against pinned byte offsets",()=>{
 const {input}=fixture(); const result=verifyRaydiumCpmmRawAccountEvidence(input);
 assert.equal(result.ok,true,result.reason); assert.equal(result.poolStateLength,637); assert.equal(result.ammConfigLength,236); assert.equal(result.executionApproved,false);
});
test("Raydium CPMM rejects wrong owner, length, discriminator, and expected account identity",()=>{
 const {input,pool,config}=fixture();
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,poolAccountInfo:{...input.poolAccountInfo,owner:"11111111111111111111111111111111"}}).reason,/owner/);
 const short=Buffer.from(pool.subarray(0,-1));
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,poolAccountInfo:account(short)}).reason,/length/);
 const badDisc=Buffer.from(pool); badDisc[0]^=1;
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,poolAccountInfo:account(badDisc)}).reason,/discriminator/);
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,expected:{...input.expected,token0Mint:key(99)}}).reason,/token0Mint/);
 const badConfig=Buffer.from(config); badConfig[9]=2;
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,ammConfigAccountInfo:account(badConfig)}).reason,/boolean/);
});
test("Raydium CPMM rejects invalid enum and never grants execution approval",()=>{
 const {input,pool}=fixture(); const invalid=Buffer.from(pool); invalid[389]=3;
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,poolAccountInfo:account(invalid)}).reason,/enum/);
 assert.equal(verifyRaydiumCpmmRawAccountEvidence(input).executionApproved,false);
});

test("Raydium CPMM rejects executable accounts, non-canonical base64, and wrong program IDs",()=>{
 const {input}=fixture();
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,poolAccountInfo:{...input.poolAccountInfo,executable:true}}).reason,/executable/);
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,poolAccountInfo:{...input.poolAccountInfo,data:["!!!!","base64"]}}).reason,/canonical base64/);
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,programId:key(99)}).reason,/program ID/);
});
test("Raydium CPMM rejects malformed AmmConfig owner and truncated account data",()=>{
 const {input,config}=fixture();
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,ammConfigAccountInfo:{...input.ammConfigAccountInfo,owner:"11111111111111111111111111111111"}}).reason,/owner/);
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,ammConfigAccountInfo:account(config.subarray(0,-1))}).reason,/length/);
});
test("Raydium CPMM rejects missing independent identity expectations",()=>{
 const {input}=fixture();
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,expected:{...input.expected,observation:undefined}}).reason,/observation/);
});

test("Raydium CPMM rejects non-canonical public-key strings in addresses and expected identities",()=>{
 const {input}=fixture();
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,poolAddress:"not-a-public-key"}).reason,/canonical 32-byte public key/);
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,ammConfigAddress:"111"}).reason,/canonical 32-byte public key/);
 assert.match(verifyRaydiumCpmmRawAccountEvidence({...input,expected:{...input.expected,token1Vault:"not-a-public-key"}}).reason,/canonical 32-byte public key/);
});
