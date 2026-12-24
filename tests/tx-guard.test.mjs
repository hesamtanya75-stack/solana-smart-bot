import test from "node:test";
import assert from "node:assert/strict";
import txGuard from "../tx-guard.js";
import jupiterDecoder from "../jupiter-v6-instruction-decoder.js";
import accountEvidenceModule from "../solana-account-evidence.js";
import { classicEvidence } from "./fixtures/classic-evidence.mjs";
// Account evidence in guard tests is created by the opaque read-only RPC verifier.

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encode58(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = "";
  while (n > 0n) {
    const r = Number(n % 58n);
    out = ALPHABET[r] + out;
    n /= 58n;
  }
  return "1".repeat(zeros) + out;
}
function key(fill) { return encode58(new Uint8Array(32).fill(fill)); }
function decode58(s) {
  let n = 0n;
  for (const ch of s) n = n * 58n + BigInt(ALPHABET.indexOf(ch));
  let h = n.toString(16); if (h.length % 2) h = "0" + h;
  const body = h === "00" ? [] : h.match(/.{2}/g).map(v => parseInt(v, 16));
  let z = 0; while (z < s.length && s[z] === "1") z++;
  const out = new Uint8Array(z + body.length); out.set(body, z);
  return Array.from(out);
}
function shortVec(n) {
  const out = [];
  do {
    let elem = n & 0x7f;
    n >>>= 7;
    if (n) elem |= 0x80;
    out.push(elem);
  } while (n);
  return out;
}
function u64le(n) {
  let x = BigInt(n);
  const out = [];
  for (let i = 0; i < 8; i++) { out.push(Number(x & 255n)); x >>= 8n; }
  return out;
}
function buildLegacy({ payer, destination, program = SYSTEM_PROGRAM, count = 1, transfer = true, readonlyUnsigned = 1, extraSigner }) {
  const keys = extraSigner ? [payer, extraSigner, destination, program] : [payer, destination, program];
  const sourceIndex = 0;
  const destinationIndex = extraSigner ? 2 : 1;
  const programIndex = keys.length - 1;
  const ix = [];
  for (let i = 0; i < count; i++) {
    const data = transfer ? [2, 0, 0, 0, ...u64le(1000)] : [9, 9, 9, 9];
    ix.push(programIndex, ...shortVec(2), sourceIndex, destinationIndex, ...shortVec(data.length), ...data);
  }
  const message = [
    extraSigner ? 2 : 1, 0, readonlyUnsigned, // fee payer plus optional additional signer
    ...shortVec(keys.length),
    ...new Array(keys.length * 32).fill(0), // replaced below by decoded base58 bytes
    ...new Array(32).fill(7),
    ...shortVec(count),
    ...ix
  ];
  // Replace the placeholder key bytes with real base58-decoded 32-byte keys.
  const decode58 = (s) => {
    let n = 0n;
    for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
    let h = n.toString(16); if (h.length % 2) h = "0" + h;
    const body = h === "00" ? [] : h.match(/.{2}/g).map(v => parseInt(v, 16));
    let z = 0; while (z < s.length && s[z] === "1") z++;
    const a = new Uint8Array(z + body.length); a.set(body, z);
    return Array.from(a);
  };
  const encodedKeys = keys.flatMap(decode58);
  const keyStart = 3 + shortVec(keys.length).length;
  message.splice(keyStart, keys.length * 32, ...encodedKeys);
  const signatureCount = extraSigner ? 2 : 1;
  const tx = [signatureCount, ...new Array(signatureCount * 64).fill(0), ...message];
  return Buffer.from(tx).toString("base64");
}
function buildV0AltTransfer({ payer, destination, tableKey, duplicateTable = false, duplicateIndex = false }) {
  const keys = [payer, SYSTEM_PROGRAM];
  const data = [2, 0, 0, 0, ...u64le(1000)];
  const lookups = duplicateIndex
    ? [...decode58(tableKey), ...shortVec(1), 0, ...shortVec(1), 0]
    : [...decode58(tableKey), ...shortVec(1), 0, ...shortVec(0)];
  if (duplicateTable) {
    lookups.push(...decode58(tableKey), ...shortVec(1), 1, ...shortVec(0));
  }
  const message = [
    0x80, 1, 0, 1,
    ...shortVec(keys.length),
    ...keys.flatMap(decode58),
    ...new Array(32).fill(7),
    ...shortVec(1),
    1, ...shortVec(2), 0, 2, ...shortVec(data.length), ...data,
    ...shortVec(duplicateTable ? 2 : 1),
    ...lookups
  ];
  return Buffer.from([1, ...new Array(64).fill(0), ...message]).toString("base64");
}
function config(wallet, recipient) {
  return {
    walletPublicKey: wallet,
    systemProgramId: SYSTEM_PROGRAM,
    allowedProgramIds: [SYSTEM_PROGRAM],
    expectedSwapAccounts: [recipient],
    maxInstructions: 4
  };
}

test("rejects a spoofed System Program ID in caller-supplied guard config", () => {
  const wallet = key(1), recipient = key(2), spoofedProgram = key(9);
  const unsafeConfig = {
    ...config(wallet, recipient),
    systemProgramId: spoofedProgram,
    allowedProgramIds: [spoofedProgram]
  };
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: "AA==",
    config: unsafeConfig
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /pinned canonical program ID/);
});

test("rejects a transaction with no instructions", () => {
  const wallet = key(1), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient, count: 0 }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /at least one instruction/);
});

test("rejects inconsistent readonly account header counts", () => {
  const wallet = key(1), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient, readonlyUnsigned: 3 }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /readonly header/);
});

test("does not mistake a valid System Program transfer for a Jupiter swap", () => {
  const wallet = key(1), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /Jupiter swap instruction decoder is not configured/);
});

test("rejects a writable System Program account", () => {
  const wallet = key(1), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient, readonlyUnsigned: 0 }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /program account must be readonly/);
});

test("rejects duplicate resolved static account keys", () => {
  const wallet = key(1), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: wallet }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicate resolved account keys/);
});

test("rejects a wrong fee payer", () => {
  const wallet = key(1), wrongPayer = key(3), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wrongPayer, destination: recipient }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /fee payer/);
});

test("rejects any signer other than the configured fee payer", () => {
  const wallet = key(1), recipient = key(2), extraSigner = key(8);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient, extraSigner }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unauthorized signer/);
});

test("rejects configuration that claims unsupported programs are allowed", () => {
  const wallet = key(1), recipient = key(2);
  assert.throws(() => txGuard.createTxGuardConfig({
    ...config(wallet, recipient),
    allowedProgramIds: [SYSTEM_PROGRAM, key(9)]
  }), /only the decoded System Program/);
});

test("rejects a program absent from the configured allowlist", () => {
  const wallet = key(1), recipient = key(2), unknownProgram = key(4);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient, program: unknownProgram, transfer: false }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unknown program/);
});

test("rejects malformed transaction bytes without throwing", () => {
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: "not-base64",
    config: config(key(1), key(2))
  });
  assert.equal(result.ok, false);
  assert.equal(typeof result.reason, "string");
});

test("rejects Base64 encodings with non-zero unused padding bits", () => {
  // "AB==" decodes to the same byte as "AA==" in permissive decoders,
  // but is not the canonical Base64 representation of that byte.
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: "AB==",
    config: config(key(1), key(2))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /canonical base64 padding bits/);
});

test("rejects instruction count above configured maximum", () => {
  const wallet = key(1), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient, count: 5 }),
    config: { ...config(wallet, recipient), maxInstructions: 4 }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /instruction count/);
});

test("rejects wallet SOL transfer to a destination outside configured swap accounts", () => {
  const wallet = key(1), recipient = key(2), attacker = key(5);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: attacker }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /destination/);
});

test("rejects duplicate program IDs in the configured allowlist", () => {
  const wallet = key(1), recipient = key(2);
  assert.throws(() => txGuard.createTxGuardConfig({
    ...config(wallet, recipient),
    allowedProgramIds: [SYSTEM_PROGRAM, SYSTEM_PROGRAM]
  }), /duplicate program IDs/);
});

test("rejects duplicate expected swap accounts instead of silently normalizing them", () => {
  const wallet = key(1), recipient = key(2);
  assert.throws(() => txGuard.createTxGuardConfig({
    ...config(wallet, recipient),
    expectedSwapAccounts: [recipient, recipient]
  }), /duplicate accounts/);
});

test("deep-freezes the normalized configuration and nested allowlists", () => {
  const wallet = key(1), recipient = key(2);
  const cfg = txGuard.createTxGuardConfig(config(wallet, recipient));
  assert.equal(Object.isFrozen(cfg), true);
  assert.equal(Object.isFrozen(cfg.allowedProgramIds), true);
  assert.equal(Object.isFrozen(cfg.expectedSwapAccounts), true);
});


test("rejects non-canonical compact-u16 lengths", () => {
  const wallet = key(1), recipient = key(2);
  const bytes = Buffer.from(buildLegacy({ payer: wallet, destination: recipient }), "base64");
  const malformed = Buffer.concat([Buffer.from([0x81, 0x00]), bytes.subarray(1)]);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: malformed.toString("base64"),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /non-canonical/);
});

test("rejects a non-zero signature slot at the unsigned guard boundary", () => {
  const wallet = key(1), recipient = key(2);
  const bytes = Buffer.from(buildLegacy({ payer: wallet, destination: recipient }), "base64");
  bytes[1] = 1;
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: bytes.toString("base64"),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /non-zero signature/);
});

test("rejects unknown System Program instruction discriminators even without wallet references", () => {
  const wallet = key(1), recipient = key(2);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildLegacy({ payer: wallet, destination: recipient, transfer: false }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /unrecognized System Program instruction/);
});

test("parses configured ALT addresses but never approves an undecoded Jupiter swap", () => {
  const wallet = key(1), recipient = key(2), tableKey = key(6);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildV0AltTransfer({ payer: wallet, destination: recipient, tableKey }),
    config: {
      ...config(wallet, recipient),
      addressLookupTables: { [tableKey]: { addresses: [recipient, key(7)] } }
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /Jupiter swap instruction decoder is not configured/);
});

test("rejects a repeated address lookup table reference", () => {
  const wallet = key(1), recipient = key(2), tableKey = key(6);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildV0AltTransfer({
      payer: wallet, destination: recipient, tableKey, duplicateTable: true
    }),
    config: {
      ...config(wallet, recipient),
      addressLookupTables: { [tableKey]: { addresses: [recipient, key(7)] } }
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicate address lookup table reference/);
});

test("rejects duplicate writable/readonly address indexes in one ALT lookup", () => {
  const wallet = key(1), recipient = key(2), tableKey = key(6);
  const result = txGuard.guardJupiterTransaction({
    transactionBase64: buildV0AltTransfer({
      payer: wallet, destination: recipient, tableKey, duplicateIndex: true
    }),
    config: {
      ...config(wallet, recipient),
      addressLookupTables: { [tableKey]: { addresses: [recipient, key(7)] } }
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicate address lookup index/);
});

test("rejects duplicate addresses in trusted ALT configuration", () => {
  const wallet = key(1), recipient = key(2), tableKey = key(6);
  assert.throws(() => txGuard.createTxGuardConfig({
    ...config(wallet, recipient),
    addressLookupTables: { [tableKey]: { addresses: [recipient, recipient] } }
  }), /duplicate addresses/);
});

test("rejects legacy split writable/readonly ALT address configuration", () => {
  const wallet = key(1), recipient = key(2), tableKey = key(6);
  assert.throws(() => txGuard.createTxGuardConfig({
    ...config(wallet, recipient),
    addressLookupTables: { [tableKey]: { writableAddresses: [recipient], readonlyAddresses: [] } }
  }), /single ordered addresses array/);
});

test("guard never throws for null or hostile input objects", () => {
  assert.equal(txGuard.guardJupiterTransaction(null).ok, false);
  const hostile = Object.defineProperty({}, "config", {
    get() { throw new Error("hostile getter"); }
  });
  const result = txGuard.guardJupiterTransaction(hostile);
  assert.equal(result.ok, false);
  assert.equal(typeof result.reason, "string");
});



function buildJupiterV6InspectionTransaction({ payer, program = jupiterDecoder.JUPITER_V6_PROGRAM_ID, data }) {
  const accounts = Array.from({ length: 9 }, (_, i) => key(i + 20));
  const keys = [payer, program, ...accounts];
  const instruction = [
    1, ...shortVec(9), ...Array.from({ length: 9 }, (_, i) => i + 2),
    ...shortVec(data.length), ...data
  ];
  const message = [
    1, 0, 10, ...shortVec(keys.length), ...keys.flatMap(decode58),
    ...new Array(32).fill(7), ...shortVec(1), ...instruction
  ];
  return Buffer.from([1, ...new Array(64).fill(0), ...message]).toString("base64");
}
function jupiterRouteInstructionData() {
  const disc = Buffer.from("e517cb977ae3ad2a", "hex");
  const step = [0, 100, 0, 1];
  return Buffer.from([
    ...disc, ...[1, 0, 0, 0], ...step,
    ...u64le(1000), ...u64le(900), 50, 0, 0
  ]);
}

test("Transaction Guard decodes one pinned Jupiter V6 instruction but never authorizes execution", () => {
  const wallet = key(1), recipient = key(2);
  const transactionBase64 = buildJupiterV6InspectionTransaction({
    payer: wallet, data: jupiterRouteInstructionData()
  });
  const result = txGuard.inspectJupiterV6Transaction({
    transactionBase64, config: config(wallet, recipient)
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.instructionDecoded, true);
  assert.equal(result.programIdentityVerified, true);
  assert.equal(result.instruction, "route");
  assert.equal(result.inAmount, "1000");
  assert.equal(result.quotedOutAmount, "900");
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("guardJupiterTransaction binds the compiled Jupiter V6 decoder but keeps execution blocked", () => {
  const wallet = key(1), recipient = key(2);
  const transactionBase64 = buildJupiterV6InspectionTransaction({
    payer: wallet, data: jupiterRouteInstructionData()
  });
  const result = txGuard.guardJupiterTransaction({
    transactionBase64, config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /decoded by Transaction Guard.*execution remains blocked/);
  assert.equal(result.instructionDecoded, true);
  assert.equal(result.programIdentityVerified, true);
  assert.equal(result.instruction, "route");
  assert.equal(result.inAmount, "1000");
  assert.equal(result.quotedOutAmount, "900");
  assert.equal(result.slippageBps, 50);
  assert.equal(result.platformFeeBps, 0);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("Transaction Guard exposes decoded Jupiter slippage and platform fee fields for evidence review only", () => {
  const wallet = key(1), recipient = key(2);
  const data = jupiterRouteInstructionData();
  const result = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildJupiterV6InspectionTransaction({ payer: wallet, data }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(typeof result.slippageBps, "number");
  assert.equal(typeof result.platformFeeBps, "number");
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("Transaction Guard inspection rejects unsupported Jupiter discriminators and remains blocked", () => {
  const wallet = key(1), recipient = key(2);
  const data = jupiterRouteInstructionData();
  data[0] ^= 0xff;
  const result = txGuard.inspectJupiterV6Transaction({
    transactionBase64: buildJupiterV6InspectionTransaction({ payer: wallet, data }),
    config: config(wallet, recipient)
  });
  assert.equal(result.ok, false);
  assert.equal(result.instructionDecoded, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});


async function makeOpaqueToken2022SourceEvidence(wallet, mint) {
  const tokenProgramId = accountEvidenceModule.TOKEN_2022_PROGRAM_ID;
  const mintBytes = new Uint8Array(166);
  mintBytes[45] = 1; mintBytes[165] = 1;
  const tokenBytes = new Uint8Array(166);
  tokenBytes.set(decode58(mint), 0); tokenBytes.set(decode58(wallet), 32);
  new DataView(tokenBytes.buffer).setBigUint64(64, 42n, true);
  tokenBytes[108] = 1; tokenBytes[165] = 2;
  const info = bytes => ({ owner: tokenProgramId, executable: false, lamports: 1000000,
    data: [Buffer.from(bytes).toString("base64"), "base64"] });
  return accountEvidenceModule.fetchAndVerifyToken2022AtaEvidence({
    wallet, mint, expectedAmount: "42",
    rpcRequest: async method => method === "getMultipleAccounts"
      ? { result: { context: { slot: 777 }, value: [info(tokenBytes), info(mintBytes)] } }
      : (() => { throw new Error("unexpected RPC method"); })()
  });
}

test("transaction guard binds opaque Token-2022 source evidence before its still-blocked decoder", async () => {
  const wallet = "11111111111111111111111111111111";
  const mint = "So11111111111111111111111111111111111111112";
  const accountEvidence = await makeOpaqueToken2022SourceEvidence(wallet, mint);
  assert.equal(accountEvidence.ok, true, accountEvidence.reason);
  const result = txGuard.guardJupiterTransactionWithEvidence({
    walletPublicKey: wallet, inputMint: mint, inAmount: "42",
    accountEvidence, transactionBase64: "not-base64",
    config: config(key(1), key(2))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /canonical base64/);
  assert.doesNotMatch(result.reason, /account amount evidence rejected/);
});

test("transaction guard rejects caller-forged Token-2022 source evidence before parsing", () => {
  const wallet = "11111111111111111111111111111111";
  const mint = "So11111111111111111111111111111111111111112";
  const forged = { ...sourceEvidence("100"), tokenProgramId: accountEvidenceModule.TOKEN_2022_PROGRAM_ID };
  const result = txGuard.guardJupiterTransactionWithEvidence({
    walletPublicKey: wallet, inputMint: mint, inAmount: "1",
    accountEvidence: forged, transactionBase64: "not-base64",
    config: config(key(1), key(2))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /opaque RPC provenance/);
});

const CLASSIC_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
function sourceEvidence(balance = "500", slot = 100) {
  return {
    ok: true,
    reason: "classic SPL ATA, wallet, mint, owner, and amount evidence validated",
    derivedAta: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    amount: balance,
    tokenProgramId: CLASSIC_TOKEN_PROGRAM,
    wallet: "11111111111111111111111111111111",
    mint: "So11111111111111111111111111111111111111112",
    slot,
    commitment: "confirmed",
    source: "solana-json-rpc"
  };
}

test("evidence-bound transaction guard rejects missing source account evidence", () => {
  const wallet = key(1), mint = key(2);
  const result = txGuard.guardJupiterTransactionWithEvidence({
    walletPublicKey: wallet, inputMint: mint, inAmount: "10",
    transactionBase64: "not-base64", config: config(wallet, key(3))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /account amount evidence rejected/);
});

test("evidence-bound transaction guard rejects insufficient source token balance before parsing transaction", async () => {
  const wallet = "11111111111111111111111111111111";
  const mint = "So11111111111111111111111111111111111111112";
  const result = txGuard.guardJupiterTransactionWithEvidence({
    walletPublicKey: wallet, inputMint: mint, inAmount: "501",
    accountEvidence: await classicEvidence({ wallet, mint, amount: "500" }),
    transactionBase64: "not-base64", config: config(key(1), key(2))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /below Jupiter inAmount/);
});

test("evidence-bound transaction guard rejects wallet or input mint mismatch", async () => {
  const wallet = "11111111111111111111111111111111";
  const mint = "So11111111111111111111111111111111111111112";
  const result = txGuard.guardJupiterTransactionWithEvidence({
    walletPublicKey: key(1), inputMint: mint, inAmount: "1",
    accountEvidence: await classicEvidence({ wallet, mint, amount: "500" }),
    transactionBase64: "not-base64", config: config(key(1), key(2))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /wallet or mint does not match/);
});

test("valid amount evidence proceeds to the transaction decoder, which remains fail-closed", async () => {
  const wallet = "11111111111111111111111111111111";
  const mint = "So11111111111111111111111111111111111111112";
  const result = txGuard.guardJupiterTransactionWithEvidence({
    walletPublicKey: wallet, inputMint: mint, inAmount: "500",
    accountEvidence: await classicEvidence({ wallet, mint, amount: "500" }),
    transactionBase64: "not-base64",
    config: config(key(1), key(2))
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /canonical base64/);
  assert.doesNotMatch(result.reason, /account amount evidence rejected/);
});

test("composed V29 wallet-token inspection rejects caller-forged evidence and remains blocked", () => {
  const result = txGuard.inspectJupiterWithWalletTokenEvidence({
    evidence: {
      ok: true,
      cpiEvidenceVerified: true,
      altEvidenceVerified: true,
      walletTokenEvidenceBound: true,
      inputAmount: "1000",
      signature: key(9),
      transactionSlot: 99,
      accountEvidenceSlot: 99,
      ammPoolIdentityVerified: true
    },
    transactionBase64: "AA==",
    config: {}
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /opaque verified V29/i);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});

test("composed V29 wallet-token inspection rejects missing evidence", () => {
  const result = txGuard.inspectJupiterWithWalletTokenEvidence({});
  assert.equal(result.ok, false);
  assert.equal(result.executionApproval, "BLOCKED");
  assert.equal(result.signingAllowed, false);
  assert.equal(result.submissionAllowed, false);
});



test("V29 Jupiter V6 decoder fails closed on all four Jupiter Aggregator route_v2 discriminators", () => {
  // Pinned first-party Jupiter RFQ SDK IDL adds these V2 instruction variants.
  // This V29 decoder is intentionally limited to the legacy V6 instruction profile.
  const v2Discriminators = [
    [187, 100, 250, 204, 49, 196, 175, 20], // route_v2
    [157, 138, 184, 82, 21, 244, 243, 36], // exact_out_route_v2
    [209, 152, 83, 147, 124, 254, 216, 233], // shared_accounts_route_v2
    [53, 96, 229, 202, 216, 187, 250, 24] // shared_accounts_exact_out_route_v2
  ];
  for (const discriminator of v2Discriminators) {
    const result = jupiterDecoder.decodeJupiterV6Instruction({
      programId: jupiterDecoder.JUPITER_V6_PROGRAM_ID,
      compiledProgramId: jupiterDecoder.JUPITER_V6_PROGRAM_ID,
      data: Uint8Array.from(discriminator),
      accountCount: 12
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /unknown or unsupported Jupiter v6 instruction discriminator/);
  }
});
