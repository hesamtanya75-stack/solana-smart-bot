import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import { inspectFinalizedBpfProgramBinaryIdentities } from "../trusted-live-evidence.mjs";

const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let result = "";
  while (number > 0n) {
    result = alphabet[Number(number % 58n)] + result;
    number /= 58n;
  }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) result = "1" + result;
  return result || "1";
}

function key(byte) {
  return encodeBase58(new Uint8Array(32).fill(byte));
}

function deriveProgramDataAddress(programId) {
  const programBytes = Buffer.from(decodeKey(programId));
  const loaderBytes = Buffer.from(decodeKey(loader));
  const marker = Buffer.from("ProgramDerivedAddress");
  for (let bump = 255; bump >= 0; bump--) {
    const digest = createHash("sha256")
      .update(Buffer.concat([programBytes, Buffer.from([bump]), loaderBytes, marker]))
      .digest();
    try {
      ed25519.ExtendedPoint.fromHex(digest);
    } catch {
      return encodeBase58(digest);
    }
  }
  throw new Error("unable to derive ProgramData PDA in test fixture");
}

test("matches independently checked upgradeable ProgramData PDA vectors", () => {
  assert.equal(
    deriveProgramDataAddress("11111111111111111111111111111111"),
    "5ReXsszTZPmCZuH7wHPoEkxqRq3Bb1xWWcim13zDH6LX"
  );
  assert.equal(
    deriveProgramDataAddress("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    "3gvYRKWyXRR9xKWe1ZjPhLY5ZJRN7KDB4rFZFGoJfFk2"
  );
});

function programAccount(programDataAddress, overrides = {}) {
  const data = Buffer.alloc(36);
  data.writeUInt32LE(2, 0);
  Buffer.from([...decodeKey(programDataAddress)]).copy(data, 4);
  return {
    owner: loader,
    executable: true,
    lamports: 1,
    data: [data.toString("base64"), "base64"],
    ...overrides
  };
}

function decodeKey(value) {
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(alphabet.indexOf(character));
  const bytes = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  for (let i = 0; i < value.length && value[i] === "1"; i++) bytes.unshift(0);
  return Uint8Array.from(bytes);
}

function programDataAccount(binary, options = {}) {
  const authority = options.authority ?? null;
  const padding = options.padding ?? Buffer.alloc(0);
  const headerLength = 45;
  const data = Buffer.alloc(headerLength + binary.length + padding.length);
  data.writeUInt32LE(3, 0);
  data.writeBigUInt64LE(BigInt(options.deploymentSlot ?? 150), 4);
  data[12] = options.authorityOption ?? (authority ? 1 : 0);
  if (authority) Buffer.from(decodeKey(authority)).copy(data, 13);
  else if (options.reservedAuthorityBytes) Buffer.from(options.reservedAuthorityBytes).copy(data, 13);
  Buffer.from(binary).copy(data, headerLength);
  Buffer.from(padding).copy(data, headerLength + binary.length);
  return {
    owner: loader,
    executable: false,
    lamports: 1,
    data: [data.toString("base64"), "base64"],
    ...options.accountOverrides
  };
}

function mockRpc(programs, programData, options = {}) {
  let call = 0;
  return async (_url, request) => {
    assert.equal(request.redirect, "error");
    const body = JSON.parse(request.body);
    assert.equal(body.method, "getMultipleAccounts");
    assert.deepEqual(body.params[1], { commitment: "finalized", encoding: "base64" });
    call++;
    if (call === 1) {
      assert.deepEqual(body.params[0], options.requestedIds);
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        context: { slot: options.programSlot ?? 190 },
        value: programs
      } });
    }
    assert.deepEqual(body.params[0], options.programDataIds);
    return Response.json({ jsonrpc: "2.0", id: 1, result: {
      context: { slot: options.dataSlot ?? options.programSlot ?? 190 },
      value: programData
    } });
  };
}

test("records the complete finalized ProgramData payload hash without approving binary identity", async () => {
  const programId = key(1);
  const programDataAddress = deriveProgramDataAddress(programId);
  const authority = key(3);
  const binary = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]);
  const fetchImpl = mockRpc(
    [programAccount(programDataAddress)],
    [programDataAccount(binary, { authority, padding: Buffer.from([0, 0, 0, 0]) })],
    { requestedIds: [programId], programDataIds: [programDataAddress] }
  );

  const result = await inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl);
  assert.equal(result.commitment, "finalized");
  assert.equal(result.scope, "upgradeable-bpf-program-and-binary-observation-only");
  assert.equal(result.programCount, 1);
  assert.equal(result.observations[0].programId, programId);
  assert.equal(result.observations[0].programDataAddress, programDataAddress);
  assert.equal(result.observations[0].deploymentSlot, "150");
  assert.equal(result.observations[0].upgradeAuthority, authority);
  assert.equal(result.observations[0].programDataPayloadSha256,
    createHash("sha256").update(Buffer.concat([binary, Buffer.from([0, 0, 0, 0])])).digest("hex"));
  assert.equal(result.observations[0].status, "finalized-bpf-binary-observed-unreviewed");
  assert.equal(result.binaryIdentityVerified, false);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});

test("uses the snapshotted program ID list if the caller mutates its array during RPC", async () => {
  const programId = key(19);
  const programDataAddress = deriveProgramDataAddress(programId);
  const programIds = [programId];
  const baseFetch = mockRpc(
    [programAccount(programDataAddress)],
    [programDataAccount(Buffer.from([3, 1, 4]))],
    { requestedIds: [programId], programDataIds: [programDataAddress] }
  );
  let calls = 0;
  const fetchImpl = async (url, request) => {
    const response = await baseFetch(url, request);
    calls++;
    if (calls === 1) programIds.length = 0;
    return response;
  };

  const result = await inspectFinalizedBpfProgramBinaryIdentities(programIds, fetchImpl);
  assert.equal(result.programCount, 1);
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].programId, programId);
});

test("supports immutable ProgramData authority option", async () => {
  const programId = key(4);
  const programDataAddress = deriveProgramDataAddress(programId);
  const fetchImpl = mockRpc(
    [programAccount(programDataAddress)],
    [programDataAccount(Buffer.from([9, 8, 7]))],
    { requestedIds: [programId], programDataIds: [programDataAddress] }
  );
  const result = await inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl);
  assert.equal(result.observations[0].upgradeAuthority, null);
  assert.equal(result.observations[0].programDataPayloadSha256,
    createHash("sha256").update(Buffer.from([9, 8, 7])).digest("hex"));
});

test("rejects invalid or duplicate program ID input before RPC", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error("unexpected RPC"); };
  await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities([], fetchImpl),
    /1-16 unique canonical program IDs/);
  await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities([key(1), key(1)], fetchImpl),
    /1-16 unique canonical program IDs/);
  await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities(["not-a-key"], fetchImpl),
    /1-16 unique canonical program IDs/);
  assert.equal(called, false);
});

test("rejects non-upgradeable or non-executable program accounts", async () => {
  const programId = key(6);
  const programDataAddress = key(7);
  const cases = [
    programAccount(programDataAddress, { owner: key(8) }),
    programAccount(programDataAddress, { executable: false }),
    programAccount(programDataAddress, { lamports: 0 })
  ];
  for (const account of cases) {
    const fetchImpl = mockRpc([account], [], {
      requestedIds: [programId], programDataIds: []
    });
    await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl),
      /not an upgradeable-BPF executable/);
  }
});

test("immutable ProgramData ignores reserved authority bytes but keeps the fixed metadata offset", async () => {
  const programId = key(14);
  const programDataAddress = deriveProgramDataAddress(programId);
  const binary = Buffer.from([7, 8, 9, 10]);
  const account = programDataAccount(binary, {
    reservedAuthorityBytes: Buffer.alloc(32, 0xa5)
  });
  const fetchImpl = mockRpc([programAccount(programDataAddress)], [account], {
    requestedIds: [programId], programDataIds: [programDataAddress]
  });
  const result = await inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl);
  assert.equal(result.observations[0].upgradeAuthority, null);
  assert.equal(result.observations[0].programDataPayloadSha256,
    createHash("sha256").update(binary).digest("hex"));
});

test("rejects malformed ProgramData ownership, state, slot, and binary bounds", async () => {
  const programId = key(9);
  const programDataAddress = deriveProgramDataAddress(programId);
  const binary = Buffer.from([1, 2, 3]);
  const valid = programDataAccount(binary);
  const cases = [
    { ...valid, owner: key(11) },
    { ...valid, executable: true },
    { ...valid, lamports: 0 },
    { ...valid, data: [Buffer.from([1, 2, 3]).toString("base64"), "base64"] },
    programDataAccount(binary, { deploymentSlot: 201 }),
    programDataAccount(binary, { authorityOption: 2 }),
    programDataAccount(Buffer.alloc(0))
  ];
  for (const account of cases) {
    const fetchImpl = mockRpc([programAccount(programDataAddress)], [account], {
      requestedIds: [programId], programDataIds: [programDataAddress]
    });
    await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl));
  }
});

test("rejects a ProgramData context that differs from the program-account context", async () => {
  const programId = key(12);
  const programDataAddress = deriveProgramDataAddress(programId);
  const fetchImpl = mockRpc(
    [programAccount(programDataAddress)],
    [programDataAccount(Buffer.from([1, 2, 3]))],
    { requestedIds: [programId], programDataIds: [programDataAddress], programSlot: 200, dataSlot: 199 }
  );
  await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl),
    /Program and ProgramData RPC contexts must match exactly/);
});

test("rejects a newer ProgramData context to prevent mixed upgrade snapshots", async () => {
  const programId = key(18);
  const programDataAddress = deriveProgramDataAddress(programId);
  const fetchImpl = mockRpc(
    [programAccount(programDataAddress)],
    [programDataAccount(Buffer.from([1, 2, 3]))],
    { requestedIds: [programId], programDataIds: [programDataAddress], programSlot: 200, dataSlot: 201 }
  );
  await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl),
    /Program and ProgramData RPC contexts must match exactly/);
});

test("rejects a Program account that points to a non-derived ProgramData address", async () => {
  const programId = key(14);
  const incorrectProgramDataAddress = key(16);
  const fetchImpl = mockRpc(
    [programAccount(incorrectProgramDataAddress)],
    [],
    { requestedIds: [programId], programDataIds: [] }
  );
  await assert.rejects(() => inspectFinalizedBpfProgramBinaryIdentities([programId], fetchImpl),
    /derived upgradeable-BPF ProgramData PDA/);
});
