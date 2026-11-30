import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { fetchFinalizedExecutableProgramEvidence } from "../solana-program-runtime-evidence.mjs";
import { deriveUpgradeableProgramDataAddress } from "../solana-programdata-evidence.mjs";

const UPGRADEABLE = "BPFLoaderUpgradeab1e11111111111111111111111";
const LEGACY_LOADER = "BPFLoader1111111111111111111111111111111111";
const PROGRAM = "11111111111111111111111111111111";
const OWNER = "Vote111111111111111111111111111111111111111";
const PROGRAMDATA_ADDRESS = (await deriveUpgradeableProgramDataAddress(PROGRAM)).address;

function decodeBase58ForTest(value) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  const tail = [];
  while (number > 0n) { tail.unshift(Number(number & 255n)); number >>= 8n; }
  let zeroes = 0;
  while (zeroes < value.length && value[zeroes] === "1") zeroes++;
  return Uint8Array.from([...new Array(zeroes).fill(0), ...tail]);
}
const PROGRAMDATA_ADDRESS_BYTES = decodeBase58ForTest(PROGRAMDATA_ADDRESS);

function b64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}
function u32(value) {
  return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255];
}
function u64(value) {
  let n = BigInt(value), out = [];
  for (let i = 0; i < 8; i++) { out.push(Number(n & 255n)); n >>= 8n; }
  return out;
}
function account(owner, bytes, executable) {
  return { owner, lamports: 1, executable, data: [b64(bytes), "base64"] };
}

test("finalized program evidence hashes upgradeable ProgramData and reports authority without approval", async () => {
  const programBytes = [...u32(2), ...PROGRAMDATA_ADDRESS_BYTES];
  const dataBytes = [...u32(3), ...u64(10), 0, ...new Uint8Array(32).fill(0xa5), ...new Uint8Array([9, 8, 7, 0, 0, 0, 0])];
  const calls = [];
  const result = await fetchFinalizedExecutableProgramEvidence([PROGRAM], async (method, params) => {
    calls.push({ method, params });
    return calls.length === 1
      ? { context: { slot: 12 }, value: [account(UPGRADEABLE, programBytes, true)] }
      : { context: { slot: 12 }, value: [account(UPGRADEABLE, dataBytes, false)] };
  }, { cryptoImpl: webcrypto });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].params[1].commitment, "finalized");
  assert.equal(result.status, "finalized-executable-payloads-hashed-unverified");
  assert.equal(result.programs[0].deploymentSlot, 10);
  assert.equal(result.programs[0].upgradeAuthority, null);
  const expectedDigest = new Uint8Array(await webcrypto.subtle.digest("SHA-256", new Uint8Array([9, 8, 7, 0, 0, 0, 0])));
  const expectedHex = Array.from(expectedDigest, byte => byte.toString(16).padStart(2, "0")).join("");
  assert.equal(result.programs[0].executablePayloadSha256, expectedHex, "hash covers the full post-metadata ProgramData payload, including trailing zero padding");
  assert.equal(result.executablePayloadHashesComputed, true);
  assert.equal(result.rpcProvenanceAuthenticated, false);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
});

test("non-upgradeable loader reports observation slot without fabricating a deployment slot", async () => {
  const result = await fetchFinalizedExecutableProgramEvidence([PROGRAM], async () => ({
    context: { slot: 42 },
    value: [account(LEGACY_LOADER, [1, 2, 3, 4], true)]
  }), { cryptoImpl: webcrypto });
  assert.equal(result.programs[0].deploymentSlot, null);
  assert.equal(result.programs[0].observedAtSlot, 42);
  assert.match(result.programs[0].executablePayloadSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.programs[0].upgradeAuthorityPolicy, "immutable-only");
  assert.equal(result.dexProgramIdentityVerified, false);
  assert.equal(result.approved, false);
});

test("rejects a Program account whose embedded ProgramData address is not the canonical PDA", async () => {
  let calls = 0;
  await assert.rejects(() => fetchFinalizedExecutableProgramEvidence([PROGRAM], async () => {
    calls++;
    return {
      context: { slot: 2 },
      value: [account(UPGRADEABLE, [...u32(2), ...new Uint8Array(32).fill(3)], true)]
    };
  }, { cryptoImpl: webcrypto }), /canonical ProgramData PDA/);
  assert.equal(calls, 1, "must reject the untrusted embedded address before fetching ProgramData");
});

test("finalized program evidence rejects writable or non-executable program accounts", async () => {
  await assert.rejects(() => fetchFinalizedExecutableProgramEvidence([PROGRAM], async () => ({
    context: { slot: 2 }, value: [account(UPGRADEABLE, [...u32(2), ...PROGRAMDATA_ADDRESS_BYTES], false)]
  }), { cryptoImpl: webcrypto }), /metadata or owner is invalid/);
});

test("finalized program evidence rejects malformed ProgramData state and unsupported loader", async () => {
  let calls = 0;
  await assert.rejects(() => fetchFinalizedExecutableProgramEvidence([PROGRAM], async () => {
    calls++;
    return calls === 1
      ? { context: { slot: 2 }, value: [account(UPGRADEABLE, [...u32(2), ...PROGRAMDATA_ADDRESS_BYTES], true)] }
      : { context: { slot: 2 }, value: [account(UPGRADEABLE, [...u32(2), ...PROGRAMDATA_ADDRESS_BYTES], false)] };
  }, { cryptoImpl: webcrypto }), /ProgramData state header is invalid/);
  await assert.rejects(() => fetchFinalizedExecutableProgramEvidence([PROGRAM], async () => ({
    context: { slot: 2 }, value: [account(OWNER, [1, 2, 3], true)]
  }), { cryptoImpl: webcrypto }), /unsupported loader/);
});

test("finalized program evidence rejects older ProgramData snapshot", async () => {
  let calls = 0;
  await assert.rejects(() => fetchFinalizedExecutableProgramEvidence([PROGRAM], async () => {
    calls++;
    return calls === 1
      ? { context: { slot: 12 }, value: [account(UPGRADEABLE, [...u32(2), ...PROGRAMDATA_ADDRESS_BYTES], true)] }
      : { context: { slot: 11 }, value: [account(UPGRADEABLE, [...u32(3), ...u64(10), 0, 9], false)] };
  }, { cryptoImpl: webcrypto }), /older than/);
});

test("reports an observed upgrade authority as unpinned until an expected authority is independently supplied", async () => {
  const programBytes = [...u32(2), ...PROGRAMDATA_ADDRESS_BYTES];
  const authorityBytes = new Uint8Array(32).fill(2);
  const dataBytes = [
    ...u32(3), ...u64(10), 1, ...authorityBytes, ...new Uint8Array([4, 5, 6])
  ];
  const result = await fetchFinalizedExecutableProgramEvidence([PROGRAM], async (method, params) =>
    params[0][0] === PROGRAM
      ? { context: { slot: 12 }, value: [account(UPGRADEABLE, programBytes, true)] }
      : { context: { slot: 12 }, value: [account(UPGRADEABLE, dataBytes, false)] },
  { cryptoImpl: webcrypto });
  assert.equal(typeof result.programs[0].upgradeAuthority, "string");
  assert.equal(result.programs[0].upgradeAuthorityPolicy, "upgrade-authority-present-unpinned");
  assert.equal(result.approved, false);
  assert.equal(result.dexProgramIdentityVerified, false);
});


test("rejects sparse and accessor-backed program ID arrays without invoking getters", async () => {
  let getterCalled = false;
  const accessorIds = [PROGRAM];
  Object.defineProperty(accessorIds, "0", {
    enumerable: true,
    get() {
      getterCalled = true;
      return PROGRAM;
    }
  });
  await assert.rejects(
    () => fetchFinalizedExecutableProgramEvidence(accessorIds, async () => ({}), { cryptoImpl: webcrypto }),
    /own data entries/
  );
  assert.equal(getterCalled, false);

  const sparseIds = [];
  sparseIds.length = 1;
  await assert.rejects(
    () => fetchFinalizedExecutableProgramEvidence(sparseIds, async () => ({}), { cryptoImpl: webcrypto }),
    /unsupported properties/
  );
});

test("rejects decorated and custom-prototype program ID arrays", async () => {
  const decorated = [PROGRAM];
  decorated.extra = true;
  await assert.rejects(
    () => fetchFinalizedExecutableProgramEvidence(decorated, async () => ({}), { cryptoImpl: webcrypto }),
    /unsupported properties/
  );
  const custom = [PROGRAM];
  Object.setPrototypeOf(custom, { inherited: true });
  await assert.rejects(
    () => fetchFinalizedExecutableProgramEvidence(custom, async () => ({}), { cryptoImpl: webcrypto }),
    /plain dense array/
  );
});


test("uses the snapshotted program ID list if the caller mutates its array during RPC", async () => {
  const programIds = [PROGRAM];
  let calls = 0;
  const result = await fetchFinalizedExecutableProgramEvidence(programIds, async () => {
    calls++;
    programIds.length = 0;
    return {
      context: { slot: 42 },
      value: [account(LEGACY_LOADER, [1, 2, 3, 4], true)]
    };
  }, { cryptoImpl: webcrypto });
  assert.equal(calls, 1);
  assert.equal(result.programs.length, 1);
  assert.equal(result.programs[0].programId, PROGRAM);
});
