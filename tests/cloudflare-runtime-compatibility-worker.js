import trustedRpcModule from "../trusted-rpc-evidence-verifier.js";
import slotHashesModule from "../slot-hashes-evidence-verifier.js";
import bindingModule from "../v0-alt-transaction-binding.js";

const { verifyTrustedRpcEvidence } = trustedRpcModule;
const { SLOT_HASHES_SYSVAR_ID, SYSVAR_PROGRAM_ID } = slotHashesModule;
const { bindV0TransactionAltSnapshots, parseV0Transaction } = bindingModule;

const ALT_PROGRAM_ID = "AddressLookupTab1e1111111111111111111111111";

function canonicalize(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite test payload number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(key => JSON.stringify(key) + ":" + canonicalize(value[key])).join(",") + "}";
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function shortVec(value) {
  const bytes = [];
  let n = value;
  while (n >= 128) {
    bytes.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  bytes.push(n);
  return bytes;
}

function concatBytes(parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function makeV0Transaction({ instructionCount = 1, instructionDataLength = 0, signatureCount = 1 } = {}) {
  const payer = new Uint8Array(32).fill(9);
  const blockhash = new Uint8Array(32).fill(3);
  const table = new Uint8Array(32).fill(7);
  const instructionData = new Uint8Array(instructionDataLength);
  const compiledInstructions = [];
  for (let i = 0; i < instructionCount; i++) {
    compiledInstructions.push(
      new Uint8Array([0]),
      new Uint8Array(shortVec(0)),
      new Uint8Array(shortVec(instructionData.length)),
      instructionData
    );
  }
  const message = concatBytes([
    new Uint8Array([0x80, signatureCount, 0, 0]),
    new Uint8Array(shortVec(1)),
    payer,
    blockhash,
    new Uint8Array(shortVec(instructionCount)),
    ...compiledInstructions,
    new Uint8Array(shortVec(1)),
    table,
    new Uint8Array(shortVec(1)),
    new Uint8Array([0]),
    new Uint8Array(shortVec(1)),
    new Uint8Array([1])
  ]);
  return {
    transactionBase64: toBase64(concatBytes([
      new Uint8Array(shortVec(signatureCount)),
      new Uint8Array(signatureCount * 64),
      message
    ])),
    table
  };
}

function makeAltData() {
  const bytes = new Uint8Array(56 + 3 * 32);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 1, true);
  view.setBigUint64(4, (1n << 64n) - 1n, true);
  view.setBigUint64(12, 90n, true);
  bytes[20] = 2;
  bytes[21] = 0;
  bytes.fill(1, 56, 88);
  bytes.fill(2, 88, 120);
  bytes.fill(3, 120, 152);
  return toBase64(bytes);
}

function makeSlotHashesData() {
  const bytes = new Uint8Array(48);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(0, 1n, true);
  view.setBigUint64(8, 99n, true);
  bytes.fill(4, 16, 48);
  return toBase64(bytes);
}

async function signEvidence(pair, providerId, operatorId, accountPubkey, owner, dataBase64, contextSlot, observedAtMs) {
  const item = {
    providerId,
    operatorId,
    method: "getAccountInfo",
    params: { pubkey: accountPubkey, encoding: "base64", commitment: "finalized" },
    commitment: "finalized",
    contextSlot,
    observedAtMs,
    account: { pubkey: accountPubkey, owner, dataBase64 }
  };
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    pair.privateKey,
    new TextEncoder().encode(canonicalize(item))
  );
  return { ...item, signatureBase64: toBase64(new Uint8Array(signature)) };
}

async function runSmoke() {
  if (!globalThis.crypto?.subtle || typeof atob !== "function" || typeof btoa !== "function") {
    throw new Error("required WebCrypto or base64 globals are unavailable");
  }
  const nowMs = Date.now();
  const pairs = [];
  const providers = [];
  for (let i = 0; i < 2; i++) {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const publicKey = toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    pairs.push(pair);
    providers.push({
      providerId: "workerd-provider-" + i,
      operatorId: "workerd-operator-" + i,
      publicKeyBase64: publicKey
    });
  }
  const policy = { quorum: 2, providers };
  const { transactionBase64, table } = makeV0Transaction();
  const tableKey = await (async () => {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let number = 0n;
    for (const byte of table) number = (number << 8n) + BigInt(byte);
    let encoded = "";
    while (number > 0n) {
      const remainder = Number(number % 58n);
      encoded = alphabet[remainder] + encoded;
      number /= 58n;
    }
    let zeros = 0;
    while (zeros < table.length && table[zeros] === 0) zeros++;
    return "1".repeat(zeros) + encoded;
  })();
  const slotHashesData = makeSlotHashesData();
  const altData = makeAltData();
  const altEvidence = [];
  const slotHashesEvidence = [];
  for (let i = 0; i < pairs.length; i++) {
    const provider = providers[i];
    altEvidence.push(await signEvidence(
      pairs[i], provider.providerId, provider.operatorId,
      tableKey, ALT_PROGRAM_ID, altData, 100, nowMs - 100
    ));
    slotHashesEvidence.push(await signEvidence(
      pairs[i], provider.providerId, provider.operatorId,
      SLOT_HASHES_SYSVAR_ID, SYSVAR_PROGRAM_ID, slotHashesData, 100, nowMs - 100
    ));
  }
  const parsed = parseV0Transaction(transactionBase64);
  if (parsed.lookups.length !== 1 || parsed.lookups[0].tableKey !== tableKey) {
    throw new Error("V0 transaction parser did not resolve the expected lookup descriptor");
  }

  const maxInstructionParse = parseV0Transaction(
    makeV0Transaction({ instructionCount: 64 }).transactionBase64
  );
  if (maxInstructionParse.instructions.length !== 64) {
    throw new Error("V0 parser did not accept the 64-instruction boundary inside workerd");
  }
  const expectParserReject = (options, label) => {
    try {
      parseV0Transaction(makeV0Transaction(options).transactionBase64);
    } catch {
      return;
    }
    throw new Error("V0 parser failed to reject " + label + " inside workerd");
  };
  expectParserReject({ instructionCount: 65 }, "65 compiled instructions");
  expectParserReject({ signatureCount: 13 }, "13 signature slots");
  expectParserReject({ instructionDataLength: 1200 }, "an oversized 1,233-byte packet");
  const result = await bindV0TransactionAltSnapshots({
    transactionBase64,
    altEvidenceByPubkey: { [tableKey]: altEvidence },
    slotHashesEvidence,
    rpcPolicy: policy,
    evaluationSlot: 100,
    nowMs
  });
  if (!result.ok) throw new Error("V0 ALT binding smoke test failed: " + result.reason);
  if (result.accountKeyCount !== 3 || result.lookupCount !== 1) {
    throw new Error("V0 ALT binding returned an unexpected resolved account-key set");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("workerd-runtime-smoke"));
  return {
    ok: true,
    runtime: "cloudflare-workerd",
    ed25519: "PASS",
    sha256: "PASS",
    base64: "PASS",
    v0Parser: "PASS",
    trustedRpcQuorum: "PASS",
    slotHashes: "PASS",
    altBinding: "PASS",
    accountKeyCount: result.accountKeyCount,
    digestBytes: digest.byteLength
  };
}

export default {
  async fetch() {
    try {
      const result = await runSmoke();
      return new Response(JSON.stringify(result), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    } catch (error) {
      return new Response(JSON.stringify({
        ok: false,
        runtime: "cloudflare-workerd",
        error: String(error?.message || error)
      }), {
        status: 500,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
  }
};
