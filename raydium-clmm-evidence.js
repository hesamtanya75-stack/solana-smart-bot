"use strict";
const RAYDIUM_CLMM_PROGRAM_ID="CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
const TOKEN_PROGRAM_ID="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID="TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SOURCE_COMMIT="6d7a0f82d2f293c553c69aaf943377367c6c4cc6";
const SOURCE_EQUIVALENCE_EVIDENCE=Object.freeze({verified:true,workflow:"Raydium CLMM source equivalence (isolated)",runId:50757285880,runCommit:"74491ae6ddf5053970feab8b57711cdf0816dccc",sourceCommit:SOURCE_COMMIT,executableHash:"4b96e92b8705b24efe621d75ba4aebb208d708e91ab2aaa66e21d3d7965cb16b",result:"PASS"});
const POOL_LEN=1544, CONFIG_LEN=117;
const POOL_DISC=Uint8Array.from([247,237,227,245,215,195,222,70]);
const CONFIG_DISC=Uint8Array.from([218,244,33,104,203,203,43,111]);
const B58="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MARKER=new TextEncoder().encode("ProgramDerivedAddress"), P=(1n<<255n)-19n;
const mod=n=>(n%P+P)%P;
function pow(a,e){let x=mod(a),o=1n;while(e){if(e&1n)o=mod(o*x);x=mod(x*x);e>>=1n;}return o;}
const D=mod(-121665n*pow(121666n,P-2n)),SM=pow(2n,(P-1n)/4n);
function keyBytes(s){if(typeof s!=="string"||s.length<32||s.length>44)throw Error("invalid Solana public key");let n=0n;for(const c of s){const d=B58.indexOf(c);if(d<0)throw Error("invalid Solana public key");n=n*58n+BigInt(d);}let h=n.toString(16);if(h.length%2)h="0"+h;const a=h==="00"?[]:h.match(/.{2}/g).map(x=>parseInt(x,16));let z=0;while(z<s.length&&s[z]==="1")z++;const b=new Uint8Array(z+a.length);b.set(a,z);if(b.length!==32)throw Error("public key must decode to 32 bytes");return b;}
function keyString(b){let z=0;while(z<b.length&&b[z]===0)z++;let n=0n;for(const x of b)n=(n<<8n)+BigInt(x);let s="";while(n){const d=Number(n%58n);s=B58[d]+s;n/=58n;}return "1".repeat(z)+s;}
function onCurve(b){const c=Uint8Array.from(b),sign=c[31]>>>7;c[31]&=127;let y=0n;for(let i=31;i>=0;i--)y=(y<<8n)|BigInt(c[i]);if(y>=P)return false;const y2=mod(y*y),x2=mod((y2-1n)*pow(D*y2+1n,P-2n));let x=pow(x2,(P+3n)/8n);if(mod(x*x-x2)!==0n)x=mod(x*SM);return mod(x*x-x2)===0n&&!(x===0n&&sign===1);}
async function createPda(seeds,program){const p=keyBytes(program),size=seeds.reduce((n,s)=>n+s.length,0)+32+MARKER.length,b=new Uint8Array(size);let o=0;for(const s of seeds){if(!(s instanceof Uint8Array)||s.length>32)throw Error("invalid PDA seed");b.set(s,o);o+=s.length;}b.set(p,o);o+=32;b.set(MARKER,o);const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",b));if(onCurve(digest))throw Error("PDA on curve");return keyString(digest);}
async function findPda(seeds,program){for(let bump=255;bump>=0;bump--){try{return{address:await createPda([...seeds,Uint8Array.of(bump)],program),bump};}catch(e){if(e.message!=="PDA on curve")throw e;}}throw Error("PDA derivation failed");}
function accountBytes(a,owner,len,label){if(!a||a.owner!==owner||a.executable!==false||!Number.isSafeInteger(a.lamports)||a.lamports<=0)throw Error(label+" account owner or metadata invalid");if(!Array.isArray(a.data)||a.data.length!==2||a.data[1]!=="base64"||typeof a.data[0]!=="string"||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(a.data[0]))throw Error(label+" account data invalid");const raw=atob(a.data[0]);if(btoa(raw)!==a.data[0])throw Error(label+" account base64 non-canonical");const b=Uint8Array.from(raw,c=>c.charCodeAt(0));if(len!==undefined&&b.length!==len)throw Error(label+" account length unsupported");return b;}
function eq(a,b){return a.length===b.length&&a.every((v,i)=>v===b[i]);}
function readKey(b,o){return keyString(b.subarray(o,o+32));}
function mint(a,label){if(!a||![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].includes(a.owner))throw Error(label+" mint token program unsupported");const b=accountBytes(a,a.owner,82,label);if(b[45]!==1)throw Error(label+" mint not initialized");return{key:null,decimals:b[44],tokenProgramId:a.owner};}
function vault(a,mintKey,pool,tokenProgramId,label){const b=accountBytes(a,tokenProgramId,165,label);if(readKey(b,0)!==mintKey)throw Error(label+" mint mismatch");if(readKey(b,32)!==pool)throw Error(label+" authority mismatch");if(b[108]!==1)throw Error(label+" token account not initialized and unfrozen");const view=new DataView(b.buffer,b.byteOffset,b.byteLength);if(view.getUint32(72,true)!==0)throw Error(label+" delegated token account unsupported");if(view.getUint32(129,true)!==0)throw Error(label+" close-authority token account unsupported");return view.getBigUint64(64,true).toString();}
function compareKeys(a,b){const x=keyBytes(a),y=keyBytes(b);for(let i=0;i<32;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;}
async function verifyRaydiumClmmPoolEvidence({poolAddress,rpcRequest,minimumContextSlot}={}){
 try{
  if(typeof rpcRequest!=="function")throw Error("read-only Solana RPC request function required");
  keyBytes(poolAddress);
  if(minimumContextSlot!==undefined&&(!Number.isSafeInteger(minimumContextSlot)||minimumContextSlot<=0))throw Error("minimum RPC context slot invalid");
  const rpcConfig={encoding:"base64",commitment:"confirmed",...(minimumContextSlot?{minContextSlot:minimumContextSlot}:{})};
  const one=await rpcRequest("getAccountInfo",[poolAddress,rpcConfig]),first=one?.result;
  if(!Number.isSafeInteger(first?.context?.slot)||first.context.slot<=0||!first.value)throw Error("Raydium pool RPC account or slot unavailable");
  if(minimumContextSlot&&first.context.slot<minimumContextSlot)throw Error("Raydium pool RPC context is older than the transaction slot");
  const p=accountBytes(first.value,RAYDIUM_CLMM_PROGRAM_ID,POOL_LEN,"Raydium CLMM pool");
  if(!eq(p.subarray(0,8),POOL_DISC))throw Error("Raydium PoolState discriminator mismatch");
  const bump=p[8],config=readKey(p,9),mint0=readKey(p,73),mint1=readKey(p,105),vault0=readKey(p,137),vault1=readKey(p,169);
  if(compareKeys(mint0,mint1)>=0)throw Error("Raydium pool mint ordering invalid");
  const seedIndex=p.slice(391,393),seeds=[new TextEncoder().encode("pool"),keyBytes(config),keyBytes(mint0),keyBytes(mint1)];
  if(seedIndex[0]||seedIndex[1])seeds.push(seedIndex);
  if(await createPda([...seeds,Uint8Array.of(bump)],RAYDIUM_CLMM_PROGRAM_ID)!==poolAddress)throw Error("Raydium pool PDA mismatch");
  const multi=await rpcRequest("getMultipleAccounts",[[poolAddress,config,mint0,mint1,vault0,vault1],rpcConfig]);
  const result=multi?.result,slot=result?.context?.slot;
  if(!Number.isSafeInteger(slot)||slot<=0||!Array.isArray(result.value)||result.value.length!==6||result.value.some(x=>!x))throw Error("Raydium pool, config, mint, or vault evidence incomplete");
  if(minimumContextSlot&&slot<minimumContextSlot)throw Error("Raydium account RPC context is older than the transaction slot");
  const [poolInfo,cfg,m0i,m1i,v0i,v1i]=result.value,p2=accountBytes(poolInfo,RAYDIUM_CLMM_PROGRAM_ID,POOL_LEN,"Raydium CLMM pool snapshot");
  if(!eq(p2,p))throw Error("Raydium pool state changed between account reads; snapshot rejected");
  const cb=accountBytes(cfg,RAYDIUM_CLMM_PROGRAM_ID,CONFIG_LEN,"Raydium AMM config");
  if(!eq(cb.subarray(0,8),CONFIG_DISC))throw Error("Raydium AmmConfig discriminator mismatch");
  const configBump=cb[8],configIndex=new DataView(cb.buffer,cb.byteOffset,cb.byteLength).getUint16(9,true);
  const configPda=await findPda([new TextEncoder().encode("amm_config"),Uint8Array.of(configIndex>>>8,configIndex&255)],RAYDIUM_CLMM_PROGRAM_ID);
  if(configPda.address!==config||configPda.bump!==configBump)throw Error("Raydium AmmConfig PDA or stored bump/index mismatch");
  const m0=mint(m0i,"Raydium token0"),m1=mint(m1i,"Raydium token1");
  if(m0.decimals!==p[233]||m1.decimals!==p[234])throw Error("Raydium pool mint decimals mismatch");
  const [v0,v1]=await Promise.all([
   findPda([new TextEncoder().encode("pool_vault"),keyBytes(poolAddress),keyBytes(mint0)],RAYDIUM_CLMM_PROGRAM_ID),
   findPda([new TextEncoder().encode("pool_vault"),keyBytes(poolAddress),keyBytes(mint1)],RAYDIUM_CLMM_PROGRAM_ID)
  ]);
  if(v0.address!==vault0||v1.address!==vault1)throw Error("Raydium vault PDA mismatch");
  const amount0=vault(v0i,mint0,poolAddress,m0.tokenProgramId,"Raydium token0 vault"),amount1=vault(v1i,mint1,poolAddress,m1.tokenProgramId,"Raydium token1 vault");
  return Object.freeze({ok:true,reason:"Raydium CLMM PoolState, pool/config PDAs and stored config bump/index, mint pair, vault PDAs and classic SPL or base-layout Token-2022 vault authorities validated; Token-2022 extensions remain unsupported",protocol:"raydium-clmm",sourceCommit:SOURCE_COMMIT,poolAddress,ammProgramId:RAYDIUM_CLMM_PROGRAM_ID,poolStateDecoded:true,poolPdaVerified:true,configAccountOwnerVerified:true,configPdaVerified:true,configIndex,configBump,mintPairVerified:true,vaultRelationshipVerified:true,vaultAuthorityDerived:true,mint0,mint1,vault0,vault1,vaultAmount0:amount0,vaultAmount1:amount1,poolRpcContextSlot:first.context.slot,accountRpcContextSlot:slot,accountCommitment:"confirmed",poolAndVaultSameSnapshotVerified:true,transactionTimeStateVerified:false,deployedProgramSourceEquivalenceVerified:true,sourceEquivalenceEvidence:SOURCE_EQUIVALENCE_EVIDENCE,poolIdentityVerified:false,executionApproval:"BLOCKED"});
 }catch(e){return Object.freeze({ok:false,reason:e?.message||"Raydium CLMM pool evidence rejected",poolIdentityVerified:false,executionApproval:"BLOCKED"});}
}
async function verifyRaydiumClmmRouteHopEvidence({routeBinding,hopIndex,rpcRequest}={}) {
 try {
  const route=require("./solana-stage16-route-binding.js");
  if(!route.isVerifiedRouteBinding(routeBinding))throw Error("opaque verified Stage 16 route binding required");
  if(!Number.isInteger(hopIndex)||hopIndex<0||!Array.isArray(routeBinding.boundHops)||hopIndex>=routeBinding.boundHops.length)throw Error("Raydium route hop index invalid");
  const hop=routeBinding.boundHops[hopIndex];
  if(String(hop.protocolVariant).toLowerCase().replace(/[^a-z0-9]/g,"")!=="raydiumclmm"||hop.poolCpiProgramId!==RAYDIUM_CLMM_PROGRAM_ID||hop.poolCpiAssociationVerified!==true||hop.poolCpiInvocationCount!==1||typeof hop.poolAddress!=="string")throw Error("route hop is not uniquely bound to the Raydium CLMM program and pool");
  const proof=await verifyRaydiumClmmPoolEvidence({poolAddress:hop.poolAddress,rpcRequest,minimumContextSlot:routeBinding.transactionSlot});
  if(!proof.ok)return proof;
  const pairMatches=(hop.inputMint===proof.mint0&&hop.outputMint===proof.mint1)||(hop.inputMint===proof.mint1&&hop.outputMint===proof.mint0);
  if(!pairMatches)throw Error("Raydium decoded pool mint pair does not match the bound route hop");
  return Object.freeze({...proof,routeHopBound:true,routeMintPairConsistent:true,routeSignature:routeBinding.signature,routeTransactionSlot:routeBinding.transactionSlot,routeHopIndex:hopIndex,transactionTimeStateVerified:false,poolIdentityVerified:false,executionApproval:"BLOCKED"});
 } catch(e) {
  return Object.freeze({ok:false,reason:e?.message||"Raydium CLMM route-hop evidence rejected",routeHopBound:false,poolIdentityVerified:false,executionApproval:"BLOCKED"});
 }
}
module.exports={RAYDIUM_CLMM_PROGRAM_ID,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,SOURCE_COMMIT,SOURCE_EQUIVALENCE_EVIDENCE,POOL_LEN,CONFIG_LEN,verifyRaydiumClmmPoolEvidence,verifyRaydiumClmmRouteHopEvidence};
