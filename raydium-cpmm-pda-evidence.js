"use strict";
const { createHash } = require("node:crypto");
const PROGRAM_ID = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const verifiedCpmmPdaVaultEvidence = new WeakSet();
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const P = (1n << 255n) - 19n;
const mod = n => ((n % P) + P) % P;
const pow = (a, e) => { let x=mod(a), n=e, out=1n; while(n){if(n&1n)out=mod(out*x);x=mod(x*x);n>>=1n;}return out; };
const D = mod(-121665n * pow(121666n, P-2n));
const SQRT_M1 = pow(2n,(P-1n)/4n);
function decode58(s){if(typeof s!=="string"||s.length<32||s.length>44)throw Error("invalid public key");let n=0n;for(const c of s){const d=B58.indexOf(c);if(d<0)throw Error("invalid public key");n=n*58n+BigInt(d);}let h=n.toString(16);if(h.length%2)h="0"+h;const body=h==="00"?Buffer.alloc(0):Buffer.from(h,"hex");let z=0;while(z<s.length&&s[z]==="1")z++;const out=Buffer.concat([Buffer.alloc(z),body]);if(out.length!==32)throw Error("public key must decode to 32 bytes");return out;}
function encode58(b){let n=BigInt("0x"+Buffer.from(b).toString("hex")||"0"),out="";while(n){const r=Number(n%58n);n/=58n;out=B58[r]+out;}let z=0;while(z<b.length&&b[z]===0)z++;return "1".repeat(z)+out;}
function isEdPoint(bytes){const b=Buffer.from(bytes);const sign=b[31]>>>7;b[31]&=0x7f;let y=0n;for(let i=31;i>=0;i--)y=(y<<8n)|BigInt(b[i]);if(y>=P)return false;const y2=mod(y*y);const x2=mod((y2-1n)*pow(mod(D*y2+1n),P-2n));let x=pow(x2,(P+3n)/8n);if(mod(x*x-x2)!==0n)x=mod(x*SQRT_M1);if(mod(x*x-x2)!==0n)return false;if(x===0n&&sign===1)return false;return true;}
function findPda(seeds,program=PROGRAM_ID){if(!Array.isArray(seeds)||seeds.length>=16)throw Error("invalid PDA seeds");for(let bump=255;bump>=0;bump--){const digest=createHash("sha256").update(Buffer.concat([...seeds,Buffer.from([bump]),decode58(program),Buffer.from("ProgramDerivedAddress")])).digest();if(!isEdPoint(digest))return {address:encode58(digest),bump};}throw Error("unable to derive PDA");}
function accountBytes(info,label){if(!info||typeof info!=="object"||Array.isArray(info)||info.executable!==false||!Number.isSafeInteger(info.lamports)||info.lamports<=0||!Array.isArray(info.data)||info.data.length!==2||info.data[1]!=="base64"||typeof info.data[0]!=="string"||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(info.data[0]))throw Error(label+" account RPC shape is invalid");const bytes=Buffer.from(info.data[0],"base64");if(bytes.toString("base64")!==info.data[0])throw Error(label+" account base64 is noncanonical");return bytes;}
function keyAt(b,o){return encode58(b.subarray(o,o+32));}
function parseTokenAccount(info,expectedProgram,expectedMint,expectedAuthority,label){if(info?.owner!==expectedProgram)throw Error(label+" token program owner mismatch");const b=accountBytes(info,label);if(expectedProgram===TOKEN){if(b.length!==165)throw Error(label+" classic token account length mismatch");}else{if(b.length<166||b[165]!==2)throw Error(label+" Token-2022 account type/length mismatch");let off=166;const seen=new Set();while(off<b.length){if(b.length-off<4){if(b.subarray(off).some(x=>x!==0))throw Error(label+" truncated TLV header");break;}const t=b.readUInt16LE(off),len=b.readUInt16LE(off+2);if(t===0){if(b.subarray(off).some(x=>x!==0))throw Error(label+" nonzero bytes after TLV terminator");break;}if(seen.has(t)||off+4+len>b.length)throw Error(label+" malformed TLV");seen.add(t);if(t!==2||len!==8)throw Error(label+" unsupported Token-2022 vault extension");off+=4+len;}}
if(keyAt(b,0)!==expectedMint)throw Error(label+" mint mismatch");if(keyAt(b,32)!==expectedAuthority)throw Error(label+" authority mismatch");if(b.readUInt32LE(72)!==0)throw Error(label+" delegate is unsupported");const nativeOption=b.readUInt32LE(109);if(nativeOption!==0&&nativeOption!==1)throw Error(label+" native option tag is invalid");if(nativeOption===0&&b.subarray(113,121).some(x=>x!==0))throw Error(label+" absent native option contains nonzero bytes");if(b[108]!==1)throw Error(label+" is not initialized and unfrozen");if(b.readUInt32LE(129)!==0)throw Error(label+" close authority is unsupported");return {mint:expectedMint,authority:expectedAuthority,amount:b.readBigUInt64LE(64).toString(),tokenProgramId:expectedProgram,accountLength:b.length};}
function parseMint(info,program,expectedDecimals,label){
if(info?.owner!==program)throw Error(label+" mint program owner mismatch");
const b=accountBytes(info,label);
if(b.length<82)throw Error(label+" mint data is truncated");
if(b[45]!==1||b[44]!==expectedDecimals)throw Error(label+" mint initialized/decimals mismatch");
const extensionTypes=[];
if(program===TOKEN_2022&&b.length>82){
if(b.length<166)throw Error(label+" Token-2022 mint extension header is truncated");
if(b.subarray(82,165).some(x=>x!==0))throw Error(label+" Token-2022 mint padding is nonzero");
if(b[165]!==1)throw Error(label+" Token-2022 mint AccountType mismatch");
let off=166;const seen=new Set();const supported=new Set([1,10,18,19,25]);
while(off<b.length){
if(b.length-off<4){if(b.subarray(off).some(x=>x!==0))throw Error(label+" Token-2022 mint TLV header is truncated");break;}
const type=b.readUInt16LE(off),len=b.readUInt16LE(off+2);
if(type===0){if(len!==0||b.subarray(off).some(x=>x!==0))throw Error(label+" Token-2022 mint TLV terminator is malformed");break;}
if(seen.has(type)||off+4+len>b.length)throw Error(label+" Token-2022 mint TLV is duplicate or truncated");
if(!supported.has(type))throw Error(label+" unsupported Token-2022 mint extension type "+type+" (Raydium CPMM source allowlist excludes TransferHook and other unsupported extensions)");
seen.add(type);extensionTypes.push(type);off+=4+len;
}
}
return {owner:program,decimals:b[44],dataLength:b.length,extensions:Object.freeze(extensionTypes)};
}
function verifyRaydiumCpmmPdaVaultEvidence({poolAddress,ammConfigAddress,accounts,rpcContextSlot,expected}={}){try{
if(!Number.isSafeInteger(rpcContextSlot)||rpcContextSlot<=0)throw Error("confirmed RPC context slot is required");
if(!Array.isArray(accounts)||accounts.length!==9||accounts.some(x=>!x))throw Error("all nine confirmed RPC accounts are required");
const [programInfo,poolInfo,configInfo,mint0Info,mint1Info,vault0Info,vault1Info,lpMintInfo,observationInfo]=accounts;
if(programInfo?.executable!==true||programInfo?.owner!=="BPFLoaderUpgradeab1e11111111111111111111111")throw Error("CPMM program account is not executable under upgradeable loader");
const pool=accountBytes(poolInfo,"PoolState"),config=accountBytes(configInfo,"AmmConfig");
if(poolInfo.owner!==PROGRAM_ID||pool.length!==637||!pool.subarray(0,8).equals(createHash("sha256").update("account:PoolState").digest().subarray(0,8)))throw Error("PoolState owner, length, or discriminator mismatch");
if(configInfo.owner!==PROGRAM_ID||config.length!==236||!config.subarray(0,8).equals(createHash("sha256").update("account:AmmConfig").digest().subarray(0,8)))throw Error("AmmConfig owner, length, or discriminator mismatch");
const f={ammConfig:keyAt(pool,8),token0Vault:keyAt(pool,72),token1Vault:keyAt(pool,104),lpMint:keyAt(pool,136),token0Mint:keyAt(pool,168),token1Mint:keyAt(pool,200),token0Program:keyAt(pool,232),token1Program:keyAt(pool,264),observation:keyAt(pool,296),authBump:pool[328]};
const index=config.readUInt16LE(10),configBump=config[8];
if (f.ammConfig !== ammConfigAddress) throw Error("PoolState AmmConfig key does not match the supplied independently derived AmmConfig PDA");
const derived={ammConfig:findPda([Buffer.from("amm_config"),Buffer.from([index>>8,index&255])]),authority:findPda([Buffer.from("vault_and_lp_mint_auth_seed")]),pool:findPda([Buffer.from("pool"),decode58(f.ammConfig),decode58(f.token0Mint),decode58(f.token1Mint)]),token0Vault:findPda([Buffer.from("pool_vault"),decode58(poolAddress),decode58(f.token0Mint)]),token1Vault:findPda([Buffer.from("pool_vault"),decode58(poolAddress),decode58(f.token1Mint)]),lpMint:findPda([Buffer.from("pool_lp_mint"),decode58(poolAddress)]),observation:findPda([Buffer.from("observation"),decode58(poolAddress)])};
for(const [k,v] of Object.entries({ammConfig:ammConfigAddress,pool:poolAddress,token0Vault:f.token0Vault,token1Vault:f.token1Vault,lpMint:f.lpMint,observation:f.observation}))if(derived[k].address!==v)throw Error(k+" PDA does not match raw PoolState/AmmConfig");
if(derived.ammConfig.bump!==configBump)throw Error("AmmConfig PDA bump mismatch");if(derived.authority.bump!==f.authBump)throw Error("CPMM authority PDA bump mismatch");
const auth=derived.authority.address;
const m0=parseMint(mint0Info,f.token0Program,pool[331],"token0 mint"),m1=parseMint(mint1Info,f.token1Program,pool[332],"token1 mint");
const v0=parseTokenAccount(vault0Info,f.token0Program,f.token0Mint,auth,"token0 vault"),v1=parseTokenAccount(vault1Info,f.token1Program,f.token1Mint,auth,"token1 vault");
if(lpMintInfo?.owner!==TOKEN)throw Error("LP mint must be owned by classic SPL Token Program");const lp=accountBytes(lpMintInfo,"LP mint");if(lp.length!==82||lp[44]!==pool[330]||lp[45]!==1)throw Error("LP mint layout, decimals, or initialized state mismatch");
if(observationInfo?.owner!==PROGRAM_ID||accountBytes(observationInfo,"observation").length!==4075)throw Error("observation account owner or size mismatch");
if(expected){for(const [k,v] of Object.entries(expected)){if(f[k]!==v)throw Error("expected "+k+" mismatch");}}
const result=Object.freeze({ok:true,source:"solana-json-rpc",commitment:"confirmed",rpcContextSlot,poolAddress,ammConfigAddress,authority:auth,derivedPdas:Object.freeze(Object.fromEntries(Object.entries(derived).map(([k,v])=>[k,Object.freeze(v)]))),poolFields:Object.freeze(f),vaults:Object.freeze({token0:Object.freeze(v0),token1:Object.freeze(v1)}),mints:Object.freeze({token0:Object.freeze(m0),token1:Object.freeze(m1)}),lpMint:Object.freeze({address:f.lpMint,decimals:lp[44]}),observation:f.observation,executionApproved:false});
verifiedCpmmPdaVaultEvidence.add(result);
return result;
}catch(e){return Object.freeze({ok:false,reason:e?.message||"CPMM PDA/vault evidence rejected",executionApproved:false});}}
function isVerifiedRaydiumCpmmPdaVaultEvidence(value){return !!value&&typeof value==="object"&&verifiedCpmmPdaVaultEvidence.has(value);}
module.exports={PROGRAM_ID,TOKEN,TOKEN_2022,findPda,verifyRaydiumCpmmPdaVaultEvidence,isVerifiedRaydiumCpmmPdaVaultEvidence};
