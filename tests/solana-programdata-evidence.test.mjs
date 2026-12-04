import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  deriveUpgradeableProgramDataAddress,
  fetchFinalizedUpgradeableProgramEvidence
} from "../solana-programdata-evidence.mjs";
import { isSolanaEd25519CurvePoint } from "../raydium-cpmm-pda.mjs";

const PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const PROGRAM_DATA = "4Ec7ZxZS6Sbdg5UGSLHbAnM7GQHp2eFd4KYWRexAipQT";
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const AUTHORITY = "So11111111111111111111111111111111111111112";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeBase58(value) {
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(ALPHABET.indexOf(character));
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  for (let index = 0; index < value.length && value[index] === "1"; index++) bytes.unshift(0);
  return Uint8Array.from(bytes);
}

function u32(value) {
  return Uint8Array.of(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255);
}

function u64(value) {
  const bytes = new Uint8Array(8);
  let number = BigInt(value);
  for (let index = 0; index < 8; index++) {
    bytes[index] = Number(number & 255n);
    number >>= 8n;
  }
  return bytes;
}

function accountData(bytes) {
  return [Buffer.from(bytes).toString("base64"), "base64"];
}

function fixture({
  deploymentSlot = 90,
  authority = null,
  programExecutable = true,
  programOwner = LOADER,
  programDataOwner = LOADER,
  contextSlot = 123,
  malformedProgramState = false,
  malformedProgramDataState = false,
  programDataAddress = PROGRAM_DATA,
  authorityOption = authority ? 1 : 0,
  reservedAuthorityByte = 0
} = {}) {
  const programDataBytes = decodeBase58(programDataAddress);
  const programBytes = new Uint8Array([
    ...u32(malformedProgramState ? 9 : 2),
    ...programDataBytes
  ]);
  const binary = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const authorityBytes = authority
    ? [...decodeBase58(authority)]
    : new Array(32).fill(reservedAuthorityByte);
  const programData = new Uint8Array([
    ...u32(malformedProgramDataState ? 8 : 3),
    ...u64(deploymentSlot),
    authorityOption,
    ...authorityBytes,
    ...binary
  ]);
  return {
    context: { slot: contextSlot },
    value: [
      {
        owner: programOwner, executable: programExecutable, lamports: 1,
        data: accountData(programBytes)
      },
      {
        owner: programDataOwner, executable: false, lamports: 1,
        data: accountData(programData)
      }
    ]
  };
}

function mockRpc(result, onRequest = () => {}) {
  return async (url, options) => {
    assert.equal(options.redirect, "error");
    onRequest(url, JSON.parse(options.body));
    return Response.json({ jsonrpc: "2.0", id: 1, result });
  };
}

test("derives the canonical loader ProgramData PDA using the sole program-id seed", async () => {
  const result = await deriveUpgradeableProgramDataAddress(PROGRAM_ID);
  assert.deepEqual(result, { address: PROGRAM_DATA, bump: 254 });
});

test("ProgramData PDA derivation uses Solana ZIP-215 curve decompression", () => {
  // Solana accepts the y=1, x=0 compressed point with either sign bit.
  // The prior local predicate rejected the sign-bit-set encoding.
  const signBitSetXZero = new Uint8Array(32);
  signBitSetXZero[0] = 1;
  signBitSetXZero[31] = 0x80;
  assert.equal(isSolanaEd25519CurvePoint(signBitSetXZero), true);
});

test("fetches Program and ProgramData together at one finalized RPC context", async () => {
  let calls = 0;
  let requested;
  const fetchImpl = mockRpc(fixture(), (url, request) => {
    calls++;
    requested = { url, request };
  });
  const proof = await fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedProgramDataAddress: PROGRAM_DATA,
    transactionSlot: 100
  }, fetchImpl);

  assert.equal(calls, 1);
  assert.equal(requested.url, "https://api.mainnet-beta.solana.com");
  assert.equal(requested.request.method, "getMultipleAccounts");
  assert.deepEqual(requested.request.params[0], [PROGRAM_ID, PROGRAM_DATA]);
  assert.deepEqual(requested.request.params[1], { commitment: "finalized", encoding: "base64" });
  assert.equal(proof.verified, true);
  assert.equal(proof.commitment, "finalized");
  assert.equal(proof.contextSlot, 123);
  assert.equal(proof.programDataDeploymentSlot, 90);
  assert.equal(proof.historicalProgramIdentityBound, false);
  assert.equal(proof.approved, false);
  assert.equal(proof.cpiVerification, false);
  assert.equal(proof.semanticInstructionVerification, false);
  assert.equal(proof.binaryIdentityVerified, false);
  assert.equal(proof.programDataPayloadSha256,
    createHash("sha256").update(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])).digest("hex"));
});

test("immutable ProgramData ignores unused authority bytes but keeps the fixed 45-byte metadata offset", async () => {
  const proof = await fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedUpgradeAuthorityPolicy: "immutable-only"
  }, mockRpc(fixture({ reservedAuthorityByte: 0xa5 })));
  assert.equal(proof.upgradeAuthority, null);
  assert.equal(proof.programDataPayloadSha256,
    createHash("sha256").update(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])).digest("hex"));
  assert.equal(proof.binaryIdentityVerified, false);
  assert.equal(proof.approved, false);
  assert.equal(proof.cpiVerification, false);
  assert.equal(proof.semanticInstructionVerification, false);
});

test("immutable ProgramData retains the loader's fixed 45-byte metadata prefix", async () => {
  const proof = await fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedUpgradeAuthorityPolicy: "immutable-only"
  }, mockRpc(fixture()));
  assert.equal(proof.upgradeAuthority, null);
  assert.equal(proof.programDataPayloadSha256,
    createHash("sha256").update(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])).digest("hex"));
  assert.equal(proof.binaryIdentityVerified, false);
});

test("never claims historical identity binding from a current finalized snapshot", async () => {
  const proof = await fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc(fixture()));
  assert.equal(proof.historicalProgramIdentityBound, false);
  assert.equal(proof.transactionSlot, null);
});

test("rejects an incorrect expected ProgramData PDA", async () => {
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedProgramDataAddress: AUTHORITY
  }, mockRpc(fixture())), /does not match the derived PDA/);
});

test("rejects Program and ProgramData owner or executable mismatches", async () => {
  for (const options of [
    { programOwner: AUTHORITY },
    { programDataOwner: AUTHORITY },
    { programExecutable: false }
  ]) {
    await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
      programId: PROGRAM_ID
    }, mockRpc(fixture(options))));
  }
});

test("rejects malformed loader state tags and a mismatched embedded ProgramData pointer", async () => {
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc(fixture({ malformedProgramState: true }))), /invalid loader state/);
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc(fixture({ malformedProgramDataState: true }))), /invalid loader state/);
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc(fixture({ programDataAddress: AUTHORITY }))),
  /does not reference its derived ProgramData PDA/);
});

test("rejects missing accounts, malformed RPC context, and unsafe deployment slots", async () => {
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc({ context: { slot: 123 }, value: [null, null] })));
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc({ context: { slot: 0 }, value: fixture().value })));
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc(fixture({ deploymentSlot: Number.MAX_SAFE_INTEGER + 1 }))));
});

test("rejects ProgramData deployments newer than the transaction slot", async () => {
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    transactionSlot: 80
  }, mockRpc(fixture({ deploymentSlot: 90 }))),
  /not active until the next slot/);
});

test("rejects a ProgramData upgrade in the transaction slot itself", async () => {
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    transactionSlot: 90
  }, mockRpc(fixture({ deploymentSlot: 90 }))),
  /not active until the next slot/);
});

test("pins upgrade authority policy and expected deployment slot", async () => {
  const pinned = await fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedUpgradeAuthorityPolicy: "pinned-authority",
    expectedUpgradeAuthority: AUTHORITY,
    expectedDeploymentSlot: 90
  }, mockRpc(fixture({ authority: AUTHORITY })));
  assert.equal(pinned.upgradeAuthority, AUTHORITY);

  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedUpgradeAuthorityPolicy: "immutable-only"
  }, mockRpc(fixture({ authority: AUTHORITY }))), /immutable-only policy/);

  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedUpgradeAuthorityPolicy: "pinned-authority",
    expectedUpgradeAuthority: PROGRAM_DATA
  }, mockRpc(fixture({ authority: AUTHORITY }))),
  /does not match the pinned authority/);

  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    expectedDeploymentSlot: 91
  }, mockRpc(fixture({ deploymentSlot: 90 }))),
  /does not match the pinned evidence/);
});

test("rejects a redirected ProgramData RPC response even when the injected fetch resolves it", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    const response = Response.json({ jsonrpc: "2.0", id: 1, result: fixture() });
    Object.defineProperty(response, "redirected", { value: true });
    return response;
  };
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, fetchImpl), /redirected response/);
  assert.equal(calls, 1);
});

test("rejects redirects for finalized ProgramData RPC requests", async () => {
  let called = false;
  const fetchImpl = async (_url, options) => {
    called = true;
    assert.equal(options.redirect, "error");
    throw new TypeError("redirect rejected");
  };
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, fetchImpl), /redirect rejected/);
  assert.equal(called, true);
});

test("rejects accessor-backed ProgramData request fields without executing getters", async () => {
  let getterReads = 0;
  const request = { programId: PROGRAM_ID };
  Object.defineProperty(request, "rpcUrl", {
    enumerable: true,
    get() {
      getterReads++;
      return "https://attacker.invalid";
    }
  });
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence(
    request, mockRpc(fixture())
  ), /cannot contain accessors/);
  assert.equal(getterReads, 0);
});

test("snapshots ProgramData request fields without invoking Proxy get traps", async () => {
  let getTrapReads = 0;
  const request = new Proxy({ programId: PROGRAM_ID }, {
    get(target, property, receiver) {
      getTrapReads++;
      return Reflect.get(target, property, receiver);
    }
  });
  const proof = await fetchFinalizedUpgradeableProgramEvidence(
    request, mockRpc(fixture())
  );
  assert.equal(proof.programId, PROGRAM_ID);
  assert.equal(getTrapReads, 0);
});

test("rejects malformed authority options and insecure RPC endpoints", async () => {
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, mockRpc(fixture({ authorityOption: 2 }))), /unsupported upgrade-authority option/);
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID,
    rpcUrl: "http://127.0.0.1:8899"
  }, mockRpc(fixture())), /HTTPS Solana RPC URL/);
  await assert.rejects(() => fetchFinalizedUpgradeableProgramEvidence({
    programId: PROGRAM_ID
  }, async () => new Response("{}", { status: 503 })), /RPC request failed/);
});
