import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {PROGRAM_ID,TOKEN,TOKEN_2022,findPda,verifyRaydiumCpmmPdaVaultEvidence,isVerifiedRaydiumCpmmPdaVaultEvidence}=require('../raydium-cpmm-pda-evidence.js');
const B58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58e(b){let n=BigInt('0x'+Buffer.from(b).toString('hex')||'0'),o='';while(n){const r=Number(n%58n);n/=58n;o=B58[r]+o;}let z=0;while(z<b.length&&b[z]===0)z++;return '1'.repeat(z)+o;}
function b58d(s){let n=0n;for(const c of s)n=n*58n+BigInt(B58.indexOf(c));let h=n.toString(16);if(h.length%2)h='0'+h;const body=h==='00'?Buffer.alloc(0):Buffer.from(h,'hex');let z=0;while(z<s.length&&s[z]==='1')z++;return Buffer.concat([Buffer.alloc(z),body]);}
function key(i){const b=Buffer.alloc(32);b[31]=i;return b58e(b);}
function info(owner,bytes,executable=false){return {owner,executable,lamports:1000000,data:[bytes.toString('base64'),'base64']};}
function tokenAccount(mint,auth,token2022=false){const b=Buffer.alloc(token2022?178:165);b58d(mint).copy(b,0);b58d(auth).copy(b,32);b.writeBigUInt64LE(123n,64);b[108]=1;if(token2022){b[165]=2;b.writeUInt16LE(2,166);b.writeUInt16LE(8,168);b.writeBigUInt64LE(5n,170);}return b;}
function fixture(){
 const mint0=key(2),mint1=key(3);
 const amm=findPda([Buffer.from('amm_config'),Buffer.from([0,11])]);
 const configKey=amm.address;
 const auth=findPda([Buffer.from('vault_and_lp_mint_auth_seed')]);
 const pool=findPda([Buffer.from('pool'),b58d(configKey),b58d(mint0),b58d(mint1)]);
 const v0=findPda([Buffer.from('pool_vault'),b58d(pool.address),b58d(mint0)]);
 const v1=findPda([Buffer.from('pool_vault'),b58d(pool.address),b58d(mint1)]);
 const lp=findPda([Buffer.from('pool_lp_mint'),b58d(pool.address)]);
 const obs=findPda([Buffer.from('observation'),b58d(pool.address)]);
 const pb=Buffer.alloc(637);createHash('sha256').update('account:PoolState').digest().subarray(0,8).copy(pb);
 [configKey,key(4),v0.address,v1.address,lp.address,mint0,mint1,TOKEN_2022,TOKEN,obs.address].forEach((k,i)=>b58d(k).copy(pb,8+i*32));pb[328]=auth.bump;pb[330]=9;pb[331]=6;pb[332]=8;
 const cb=Buffer.alloc(236);createHash('sha256').update('account:AmmConfig').digest().subarray(0,8).copy(cb);cb[8]=amm.bump;cb.writeUInt16LE(11,10);
 const m0=Buffer.alloc(82);m0[44]=6;m0[45]=1;const m1=Buffer.alloc(82);m1[44]=8;m1[45]=1;const lpb=Buffer.alloc(82);lpb[44]=9;lpb[45]=1;const program=Buffer.alloc(36);program.writeUInt32LE(2,0);
 const accounts=[info('BPFLoaderUpgradeab1e11111111111111111111111',program,true),info(PROGRAM_ID,pb),info(PROGRAM_ID,cb),info(TOKEN_2022,m0),info(TOKEN,m1),info(TOKEN_2022,tokenAccount(mint0,auth.address,true)),info(TOKEN,tokenAccount(mint1,auth.address)),info(TOKEN,lpb),info(PROGRAM_ID,Buffer.alloc(4075))];
 return {input:{poolAddress:pool.address,ammConfigAddress:amm.address,accounts,rpcContextSlot:484483499},auth};
}
test('derives all CPMM PDAs and validates mixed Token-2022/classic vault accounts',()=>{const {input}=fixture();const r=verifyRaydiumCpmmPdaVaultEvidence(input);assert.equal(r.ok,true,r.reason);assert.equal(r.executionApproved,false);assert.equal(r.rpcContextSlot,484483499);assert.equal(isVerifiedRaydiumCpmmPdaVaultEvidence(r),true);assert.equal(isVerifiedRaydiumCpmmPdaVaultEvidence({...r}),false);assert.equal(isVerifiedRaydiumCpmmPdaVaultEvidence(r),true);assert.equal(isVerifiedRaydiumCpmmPdaVaultEvidence({...r}),false);assert.equal(r.vaults.token0.tokenProgramId,TOKEN_2022);assert.equal(r.vaults.token1.tokenProgramId,TOKEN);});
test('rejects vault mint and authority mismatches',()=>{const {input}=fixture();const bad=structuredClone(input);bad.accounts[5].data[0]=tokenAccount(key(99),findPda([Buffer.from('vault_and_lp_mint_auth_seed')]).address,true).toString('base64');assert.equal(verifyRaydiumCpmmPdaVaultEvidence(bad).ok,false);const bad2=structuredClone(input);bad2.accounts[6].data[0]=tokenAccount(key(3),key(88)).toString('base64');assert.match(verifyRaydiumCpmmPdaVaultEvidence(bad2).reason,/authority mismatch/);});
test('rejects unsupported Token-2022 vault extensions and incomplete RPC snapshots',()=>{const {input}=fixture();const bad=structuredClone(input);const b=Buffer.from(bad.accounts[5].data[0],'base64');b.writeUInt16LE(99,166);bad.accounts[5].data[0]=b.toString('base64');assert.match(verifyRaydiumCpmmPdaVaultEvidence(bad).reason,/unsupported Token-2022/);assert.match(verifyRaydiumCpmmPdaVaultEvidence({...input,accounts:input.accounts.slice(0,8)}).reason,/nine confirmed/);assert.match(verifyRaydiumCpmmPdaVaultEvidence({...input,rpcContextSlot:0}).reason,/context slot/);});

test('rejects Token-2022 TransferHook mint extension because pinned CPMM source does not support it',()=>{
 const {input}=fixture();const bad=structuredClone(input);
 const mint=Buffer.alloc(166+4+64);Buffer.from(bad.accounts[3].data[0],'base64').copy(mint,0);
 mint[165]=1;mint.writeUInt16LE(14,166);mint.writeUInt16LE(64,168);
 bad.accounts[3].data[0]=mint.toString('base64');
 assert.equal(verifyRaydiumCpmmPdaVaultEvidence(bad).ok,false);
 assert.match(verifyRaydiumCpmmPdaVaultEvidence(bad).reason,/unsupported Token-2022 mint extension type 14/);
});
