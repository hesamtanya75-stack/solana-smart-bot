import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import {
  deriveProgramDerivedAddress, deriveAssociatedTokenAddress,
  verifyTokenAccountOwnership, createReadOnlyProgramIdentityResolver
} from "../solana-account-ownership-audit.js";

const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const PROGRAM = new PublicKey("11111111111111111111111111111111");
const AUTHORITY = new PublicKey("Vote111111111111111111111111111111111111111");
const MINT = new PublicKey("So11111111111111111111111111111111111111112");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

function accountResponse(id, value, slot = 100) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: { context: { slot }, value } }));
}
function encode(bytes) { return Buffer.from(bytes).toString("base64"); }
async function fixture({ wrongProgramOwner = false, wrongDataOwner = false, executableData = false,
  wrongProgramData = false, authority = AUTHORITY, slot = 100, dataSlot = 101 } = {}) {
  const [programData] = await PublicKey.findProgramAddress([PROGRAM.toBytes()], new PublicKey(LOADER));
  const programBytes = Buffer.alloc(36);
  programBytes.writeUInt32LE(2, 0);
  Buffer.from((wrongProgramData ? new PublicKey("11111111111111111111111111111111") : programData).toBytes()).copy(programBytes, 4);
  const dataBytes = Buffer.alloc(45 + 8);
  dataBytes.writeUInt32LE(3, 0);
  dataBytes.writeBigUInt64LE(90n, 4);
  dataBytes[12] = authority ? 1 : 0;
  if (authority) Buffer.from(authority.toBytes()).copy(dataBytes, 13);
  Buffer.from("MAINNET1", "ascii").copy(dataBytes, 45);
  return {
    programData, slot, dataSlot,
    programAccount: { owner: wrongProgramOwner ? "11111111111111111111111111111111" : LOADER, executable: true, data: [encode(programBytes), "base64"] },
    dataAccount: { owner: wrongDataOwner ? "11111111111111111111111111111111" : LOADER, executable: executableData, data: [encode(dataBytes), "base64"] }
  };
}
function mockFetch(fx, { genesis = GENESIS, malformedId = false } = {}) {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const request = JSON.parse(init.body);
    calls.push(request);
    if (request.method === "getGenesisHash") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: malformedId ? 999 : request.id, result: genesis }));
    }
    const isProgram = request.params[0] === PROGRAM.toBase58();
    const isHeaderSlice = request.params[1]?.dataSlice?.length === 45;
    const observedDataAccount = isHeaderSlice
      ? { ...fx.dataAccount, data: [fx.dataAccount.data[0].slice(0, 60), "base64"] }
      : fx.dataAccount;
    return accountResponse(malformedId ? 999 : request.id,
      isProgram ? fx.programAccount : observedDataAccount, isProgram ? fx.slot : fx.dataSlot);
  };
  return { fetchImpl, calls };
}

test("derives deterministic PDA and checks an explicitly expected address", async () => {
  const seeds = [Buffer.from("vault"), PROGRAM.toBytes()];
  const result = await deriveProgramDerivedAddress({ programId: PROGRAM.toBase58(), seeds });
  const [expected, bump] = await PublicKey.findProgramAddress(seeds, PROGRAM);
  assert.equal(result.address, expected.toBase58());
  assert.equal(result.bump, bump);
  assert.equal(result.onchainAccountOwnershipVerified, false);
  assert.equal(result.execution, "not-authorized");
  await assert.rejects(deriveProgramDerivedAddress({
    programId: PROGRAM.toBase58(), seeds, expectedAddress: "11111111111111111111111111111111"
  }), /does not match/);
});

test("rejects malformed PDA seeds, more than 15 caller seeds and invalid expected keys", async () => {
  await assert.rejects(deriveProgramDerivedAddress({ programId: PROGRAM.toBase58(), seeds: [] }));
  await assert.rejects(deriveProgramDerivedAddress({ programId: PROGRAM.toBase58(), seeds: [new Uint8Array(33)] }));
  await assert.rejects(deriveProgramDerivedAddress({
    programId: PROGRAM.toBase58(), seeds: Array.from({ length: 16 }, () => new Uint8Array(1))
  }));
  await assert.rejects(deriveProgramDerivedAddress({
    programId: PROGRAM.toBase58(), seeds: [new Uint8Array(1)], expectedAddress: "not-a-key"
  }));
});

test("derives associated token account using owner, token program and mint seeds", async () => {
  const [expected] = await PublicKey.findProgramAddress(
    [AUTHORITY.toBytes(), TOKEN_PROGRAM.toBytes(), MINT.toBytes()],
    new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
  );
  const result = await deriveAssociatedTokenAddress({
    owner: AUTHORITY.toBase58(), mint: MINT.toBase58(), tokenProgram: TOKEN_PROGRAM.toBase58()
  });
  assert.equal(result.address, expected.toBase58());
});

test("checks parsed token-account authority, mint and optional associated PDA", async () => {
  const associated = (await deriveAssociatedTokenAddress({
    owner: AUTHORITY.toBase58(), mint: MINT.toBase58(), tokenProgram: TOKEN_PROGRAM.toBase58()
  })).address;
  const account = { kind: "token-account", address: associated, owner: AUTHORITY.toBase58(), mint: MINT.toBase58(), tokenProgram: TOKEN_PROGRAM.toBase58() };
  const result = await verifyTokenAccountOwnership({
    account, expectedOwner: AUTHORITY.toBase58(), expectedMint: MINT.toBase58(), expectedAssociatedAddress: associated
  });
  assert.equal(result.ok, true);
  assert.equal(result.associatedAddress, associated);
  assert.equal(result.cryptographicProof, false);
  assert.equal(result.execution, "not-authorized");
  await assert.rejects(verifyTokenAccountOwnership({
    account, expectedOwner: PROGRAM.toBase58(), expectedMint: MINT.toBase58()
  }), /authority/);
  await assert.rejects(verifyTokenAccountOwnership({
    account, expectedOwner: AUTHORITY.toBase58(), expectedMint: PROGRAM.toBase58()
  }), /mint/);
  await assert.rejects(verifyTokenAccountOwnership({
    account, expectedOwner: AUTHORITY.toBase58(), expectedMint: MINT.toBase58(),
    expectedAssociatedAddress: PROGRAM.toBase58()
  }), /associated token account PDA/);
});

test("rejects token-account ownership claims from unsupported token programs", async () => {
  const account = {
    kind: "token-account",
    address: PROGRAM.toBase58(),
    owner: AUTHORITY.toBase58(),
    mint: MINT.toBase58(),
    tokenProgram: PROGRAM.toBase58()
  };
  await assert.rejects(verifyTokenAccountOwnership({
    account,
    expectedOwner: AUTHORITY.toBase58(),
    expectedMint: MINT.toBase58()
  }), /not an explicitly supported SPL Token program/);
});

test("verifies finalized upgradeable program identity, cluster, loader, ProgramData PDA and authority", async () => {
  const fx = await fixture(), mock = mockFetch(fx);
  const verify = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: mock.fetchImpl
  });
  const result = await verify({ programId: PROGRAM.toBase58(), expectedUpgradeAuthority: AUTHORITY.toBase58() });
  assert.equal(result.ok, true);
  assert.equal(result.programDataAddress, fx.programData.toBase58());
  assert.equal(result.upgradeAuthority, AUTHORITY.toBase58());
  assert.equal(result.upgradeAuthorityExpectationProvided, true);
  assert.equal(result.upgradeAuthorityMatched, true);
  assert.equal(result.programDataHeaderOnly, true);
  assert.equal(result.deployedBytecodeSha256, null);
  assert.equal(result.deployedBytecodeHashVerified, false);
  assert.equal(result.cryptographicProof, false);
  assert.equal(result.execution, "not-authorized");
  assert.deepEqual(mock.calls.map(call => call.method), ["getGenesisHash", "getAccountInfo", "getAccountInfo"]);
  assert.equal(mock.calls[1].params[1].commitment, "finalized");
  assert.equal(mock.calls[2].params[1].minContextSlot, fx.slot);
  assert.deepEqual(mock.calls[2].params[1].dataSlice, { offset: 0, length: 45 });
});

test("reads only the 45-byte ProgramData header and never claims deployed bytecode identity", async () => {
  const fx = await fixture();
  const mock = mockFetch(fx);
  const verify = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: mock.fetchImpl
  });
  const result = await verify({ programId: PROGRAM.toBase58() });
  assert.equal(result.ok, true);
  assert.equal(mock.calls[2].params[1].dataSlice.length, 45);
  assert.equal(result.upgradeAuthorityExpectationProvided, false);
  assert.equal(result.upgradeAuthorityMatched, null);
  assert.equal(result.programDataHeaderOnly, true);
  assert.equal(result.deployedBytecodeSha256, null);
  assert.equal(result.deployedBytecodeHashVerified, false);
  assert.equal(result.cryptographicProof, false);
  assert.equal(result.execution, "not-authorized");
});

test("recognizes immutable ProgramData authority", async () => {
  const mock = mockFetch(await fixture({ authority: null }));
  const verify = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: mock.fetchImpl
  });
  const result = await verify({ programId: PROGRAM.toBase58(), expectedUpgradeAuthority: null });
  assert.equal(result.immutable, true);
  assert.equal(result.upgradeAuthority, null);
});

test("fails closed for wrong cluster genesis hash and mismatched RPC envelope", async () => {
  const wrong = mockFetch(await fixture(), { genesis: "11111111111111111111111111111111" });
  const verifyWrong = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: wrong.fetchImpl
  });
  await assert.rejects(verifyWrong({ programId: PROGRAM.toBase58() }), /genesis hash/);
  const bad = mockFetch(await fixture(), { malformedId: true });
  const verifyBad = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: bad.fetchImpl
  });
  await assert.rejects(verifyBad({ programId: PROGRAM.toBase58() }), /envelope mismatch/);
});


test("reports bounded JSON-RPC provider errors with method and code without accepting them", async () => {
  const fx = await fixture();
  const fetchImpl = async (_url, init) => {
    const request = JSON.parse(init.body);
    if (request.method === "getGenesisHash") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: GENESIS }));
    }
    return new Response(JSON.stringify({
      jsonrpc: "2.0", id: request.id,
      error: { code: -32007, message: "Account data temporarily unavailable\\nretry later" }
    }));
  };
  const verify = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl
  });
  await assert.rejects(
    verify({ programId: PROGRAM.toBase58() }),
    error => error.message.includes("getAccountInfo failed (code -32007): Account data temporarily unavailable retry later")
  );
});

test("fails closed for wrong program owner, wrong ProgramData owner and executable ProgramData", async () => {
  for (const options of [{ wrongProgramOwner: true }, { wrongDataOwner: true }, { executableData: true }]) {
    const mock = mockFetch(await fixture(options));
    const verify = createReadOnlyProgramIdentityResolver({
      rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: mock.fetchImpl
    });
    await assert.rejects(verify({ programId: PROGRAM.toBase58() }));
  }
});

test("fails closed for wrong ProgramData PDA, slot regression and wrong upgrade authority", async () => {
  const badPda = mockFetch(await fixture({ wrongProgramData: true }));
  const verifyPda = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: badPda.fetchImpl
  });
  await assert.rejects(verifyPda({ programId: PROGRAM.toBase58() }), /ProgramData address/);
  const regression = mockFetch(await fixture({ dataSlot: 99 }));
  const verifySlot = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: regression.fetchImpl
  });
  await assert.rejects(verifySlot({ programId: PROGRAM.toBase58() }));
  const wrongAuthority = mockFetch(await fixture());
  const verifyAuthority = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, fetchImpl: wrongAuthority.fetchImpl
  });
  await assert.rejects(verifyAuthority({
    programId: PROGRAM.toBase58(), expectedUpgradeAuthority: "11111111111111111111111111111111"
  }), /upgrade authority/);
});

test("observes finalized deployed bytecode digest without claiming trusted identity", async () => {
  const fx = await fixture();
  const mock = mockFetch(fx);
  const verify = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid",
    expectedGenesisHash: GENESIS,
    fetchImpl: mock.fetchImpl,
    includeDeployedBytecodeHash: true
  });
  const result = await verify({ programId: PROGRAM.toBase58() });
  const expectedHash = createHash("sha256").update(Buffer.from("MAINNET1", "ascii")).digest("hex");
  assert.equal(result.ok, true);
  assert.equal(result.programDataHeaderOnly, false);
  assert.equal(result.deployedBytecodeSha256, expectedHash);
  assert.equal(result.deployedBytecodeHashObserved, true);
  assert.equal(result.deployedBytecodeHashVerified, false);
  assert.deepEqual(mock.calls.map(call => call.method), ["getGenesisHash", "getAccountInfo", "getAccountInfo", "getAccountInfo"]);
  assert.equal(mock.calls[3].params[1].dataSlice, undefined);
  assert.equal(result.execution, "not-authorized");
});

test("accepts valid numeric Content-Length headers while reading RPC responses", async () => {
  const fx = await fixture();
  const mock = mockFetch(fx);
  const fetchImpl = async (...args) => {
    const response = await mock.fetchImpl(...args);
    const body = await response.text();
    return new Response(body, {
      headers: { "content-length": String(Buffer.byteLength(body, "utf8")) }
    });
  };
  const verify = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid",
    expectedGenesisHash: GENESIS,
    fetchImpl
  });
  const result = await verify({ programId: PROGRAM.toBase58() });
  assert.equal(result.ok, true);
});

test("cancels program identity RPC stream when actual bytes exceed the configured limit", async () => {
  let cancelled = false;
  const fetchImpl = async () => ({
    ok: true,
    headers: { get: () => null },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(128 * 1024 + 1));
      },
      cancel() { cancelled = true; }
    })
  });
  const verify = createReadOnlyProgramIdentityResolver({
    rpcUrl: "https://rpc.example.invalid",
    expectedGenesisHash: GENESIS,
    fetchImpl
  });
  await assert.rejects(verify({ programId: PROGRAM.toBase58() }), /malformed JSON/);
  assert.equal(cancelled, true);
});

test("rejects non-HTTPS RPC endpoint and invalid timeout", () => {
  assert.throws(() => createReadOnlyProgramIdentityResolver({ rpcUrl: "http://rpc.example.invalid", expectedGenesisHash: GENESIS }));
  assert.throws(() => createReadOnlyProgramIdentityResolver({ rpcUrl: "https://rpc.example.invalid", expectedGenesisHash: GENESIS, timeoutMs: 99 }));
});
