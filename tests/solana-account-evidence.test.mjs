import test from "node:test";
import assert from "node:assert/strict";
import evidence from "../solana-account-evidence.js";

const WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";
const MINT = "So11111111111111111111111111111111111111112";
const TOKEN = evidence.TOKEN_PROGRAM_ID;
function keyBytes(s) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const c of s) n = n * 58n + BigInt(alphabet.indexOf(c));
  let h = n.toString(16); if (h.length % 2) h = "0" + h;
  const body = h === "00" ? [] : h.match(/.{2}/g).map(x => parseInt(x, 16));
  let z = 0; while (z < s.length && s[z] === "1") z++;
  const out = new Uint8Array(z + body.length); out.set(body, z); return out;
}
function accountInfo(owner, bytes) {
  return { owner, executable: false, lamports: 2039280, data: [Buffer.from(bytes).toString("base64"), "base64"] };
}
async function rpcAtaEvidence(mint, ata, amount, slot = 123456) {
  const token = new Uint8Array(165);
  token.set(keyBytes(mint), 0); token.set(keyBytes(WALLET), 32);
  new DataView(token.buffer).setBigUint64(64, BigInt(amount), true); token[108] = 1;
  const mintData = new Uint8Array(82); mintData[45] = 1;
  return evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint, expectedAmount: String(amount),
    rpcRequest: async () => ({ result: { context: { slot }, value: [
      accountInfo(TOKEN, token), accountInfo(TOKEN, mintData)
    ] } })
  });
}
async function fixture(amount = 42n) {
  const ata = await evidence.deriveAssociatedTokenAddress(WALLET, MINT);
  const token = new Uint8Array(165);
  token.set(keyBytes(MINT), 0); token.set(keyBytes(WALLET), 32);
  new DataView(token.buffer).setBigUint64(64, amount, true); token[108] = 1;
  const mint = new Uint8Array(82); mint[45] = 1;
  return { wallet: WALLET, mint: MINT, tokenAccountAddress: ata,
    tokenAccountInfo: accountInfo(TOKEN, token), mintAccountInfo: accountInfo(TOKEN, mint), expectedAmount: amount.toString() };
}

test("binds verified source and destination ATA evidence to the Jupiter route and input amount", async () => {
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const sourceAta = await evidence.deriveAssociatedTokenAddress(WALLET, MINT);
  const destinationAta = await evidence.deriveAssociatedTokenAddress(WALLET, outputMint);
  const routeBinding = {
    ok: true,
    accountBindingsVerified: true,
    resolvedAccounts: [TOKEN, WALLET, sourceAta, destinationAta, "DestinationVault111111111111111111111111111", outputMint, "FeeAccount11111111111111111111111111111111", "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf", "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
    decodedInstruction: { instruction: "route", inAmount: "75" }
  };
  const rpcEvidence = (mint, derivedAta, amount) => rpcAtaEvidence(mint, derivedAta, amount);
  const sourceEvidence = await rpcWsolEvidence("100");
  const userDestinationEvidence = await rpcEvidence(outputMint, destinationAta, "0");
  const result = evidence.bindJupiterRouteWalletTokenEvidence({
    routeBinding, walletPublicKey: WALLET, expectedInputMint: MINT, expectedOutputMint: outputMint,
    sourceEvidence, userDestinationEvidence
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(Object.isFrozen(sourceEvidence), true);
  assert.equal(Object.isFrozen(userDestinationEvidence), true);
  assert.throws(() => { sourceEvidence.amount = "999999"; }, TypeError);
  assert.equal(result.walletTokenEvidenceBound, true);
  assert.equal(result.sourceBalanceCoversInput, true);
  assert.equal(result.sharedRpcContextSlot, 123456);
  assert.equal(result.inputAmount, "75");
  assert.equal(result.executionApproved, false);
  const forged = evidence.bindJupiterRouteWalletTokenEvidence({
    routeBinding, walletPublicKey: WALLET, expectedInputMint: MINT, expectedOutputMint: outputMint,
    sourceEvidence: { ...(await rpcWsolEvidence("100")) },
    userDestinationEvidence: await rpcEvidence(outputMint, destinationAta, "0")
  });
  assert.equal(forged.ok, false);
  assert.match(forged.reason, /not verified confirmed classic SPL ATA evidence/);
});

test("rejects route token evidence with insufficient source balance, wrong mint, or mismatched RPC slot", async () => {
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const sourceAta = await evidence.deriveAssociatedTokenAddress(WALLET, MINT);
  const destinationAta = await evidence.deriveAssociatedTokenAddress(WALLET, outputMint);
  const routeBinding = {
    ok: true, accountBindingsVerified: true,
    resolvedAccounts: [TOKEN, WALLET, sourceAta, destinationAta, "DestinationVault111111111111111111111111111", outputMint, "FeeAccount11111111111111111111111111111111", "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf", "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
    decodedInstruction: { instruction: "route", inAmount: "75" }
  };
  const rpcEvidence = (mint, derivedAta, amount, slot=123456) => rpcAtaEvidence(mint, derivedAta, amount, slot);
  const base = {
    routeBinding, walletPublicKey: WALLET, expectedInputMint: MINT, expectedOutputMint: outputMint,
    sourceEvidence: await rpcWsolEvidence("74"),
    userDestinationEvidence: await rpcEvidence(outputMint, destinationAta, "0")
  };
  let result = evidence.bindJupiterRouteWalletTokenEvidence(base);
  assert.equal(result.ok, false);
  assert.match(result.reason, /below the Jupiter input amount/);

  result = evidence.bindJupiterRouteWalletTokenEvidence({
    ...base,
    sourceEvidence: await rpcWsolEvidence("100", 123456),
    userDestinationEvidence: await rpcEvidence(outputMint, destinationAta, "0", 123457)
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /share the same RPC context slot/);

  const wrongRouteBinding = {
    ...routeBinding,
    resolvedAccounts: [...routeBinding.resolvedAccounts]
  };
  wrongRouteBinding.resolvedAccounts[2] = "WrongSourceAta1111111111111111111111111111";
  result = evidence.bindJupiterRouteWalletTokenEvidence({
    ...base,
    routeBinding: wrongRouteBinding,
    sourceEvidence: await rpcWsolEvidence("100")
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /source token account is not verified/);
});

test("verifies destination vault token account authority, output mint, and initialized classic SPL state", async () => {
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const vaultAddress = "9xQeWvG816bUx9EPjHmaT23yvVMqQhG5Y4M9nqR7V4m";
  const token = new Uint8Array(165);
  token.set(keyBytes(outputMint), 0);
  token.set(keyBytes(WALLET), 32);
  new DataView(token.buffer).setBigUint64(64, 987654n, true);
  token[108] = 1;
  const mint = new Uint8Array(82);
  mint[45] = 1;
  const input = {
    tokenAccountAddress: vaultAddress,
    expectedAuthority: WALLET,
    expectedMint: outputMint,
    tokenAccountInfo: accountInfo(TOKEN, token),
    mintAccountInfo: accountInfo(TOKEN, mint)
  };
  const result = await evidence.verifyClassicSplTokenVaultEvidence(input);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.tokenAccountAddress, vaultAddress);
  assert.equal(result.authority, WALLET);
  assert.equal(result.mint, outputMint);
  assert.equal(result.amount, "987654");
  assert.equal(result.tokenProgramId, TOKEN);

  const wrongAuthority = await evidence.verifyClassicSplTokenVaultEvidence({
    ...input, expectedAuthority: "11111111111111111111111111111111"
  });
  assert.equal(wrongAuthority.ok, false);
  assert.match(wrongAuthority.reason, /authority does not match/);

  const wrongMint = await evidence.verifyClassicSplTokenVaultEvidence({
    ...input, expectedMint: MINT
  });
  assert.equal(wrongMint.ok, false);
  assert.match(wrongMint.reason, /mint does not match/);

  const delegated = Uint8Array.from(token);
  delegated[72] = 1;
  delegated.set(keyBytes(WALLET), 76);
  const rejectedDelegate = await evidence.verifyClassicSplTokenVaultEvidence({
    ...input, tokenAccountInfo: accountInfo(TOKEN, delegated)
  });
  assert.equal(rejectedDelegate.ok, false);
  assert.match(rejectedDelegate.reason, /delegated token accounts/);
});

test("destination vault parser evidence cannot bind to Jupiter without independent AMM authority provenance", async () => {
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const vaultAddress = "9xQeWvG816bUx9EPjHmaT23yvVMqQhG5Y4M9nqR7V4m";
  const sourceAta = await evidence.deriveAssociatedTokenAddress(WALLET, MINT);
  const userDestinationAta = await evidence.deriveAssociatedTokenAddress(WALLET, outputMint);
  const routeBinding = {
    ok: true, accountBindingsVerified: true,
    resolvedAccounts: [TOKEN, WALLET, sourceAta, userDestinationAta, vaultAddress, outputMint, "FeeAccount11111111111111111111111111111111", "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf", "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
    decodedInstruction: { instruction: "route", inAmount: "1" }
  };
  const walletTokenEvidence = evidence.bindJupiterRouteWalletTokenEvidence({
    routeBinding, walletPublicKey: WALLET, expectedInputMint: MINT, expectedOutputMint: outputMint,
    sourceEvidence: await rpcWsolEvidence("10", 456789),
    userDestinationEvidence: await rpcAtaEvidence(outputMint, userDestinationAta, "0", 456789)
  });
  const vaultToken = new Uint8Array(165);
  vaultToken.set(keyBytes(outputMint), 0); vaultToken.set(keyBytes(WALLET), 32);
  new DataView(vaultToken.buffer).setBigUint64(64, 987654n, true); vaultToken[108] = 1;
  const vaultMint = new Uint8Array(82); vaultMint[45] = 1;
  const vaultEvidence = await evidence.fetchAndVerifyClassicSplTokenVaultEvidence({
    tokenAccountAddress: vaultAddress, expectedAuthority: WALLET, expectedMint: outputMint,
    rpcRequest: async () => ({ result: { context: { slot: 456789 }, value: [
      accountInfo(TOKEN, vaultToken), accountInfo(TOKEN, vaultMint)
    ] } })
  });
  assert.equal(vaultEvidence.ok, true, vaultEvidence.reason);
  assert.equal(vaultEvidence.amount, "987654");
  assert.equal(Object.isFrozen(vaultEvidence), true);
  assert.equal(Object.isFrozen(walletTokenEvidence), true);

  const result = evidence.bindJupiterRouteDestinationVaultEvidence({
    routeBinding, expectedOutputMint: outputMint, expectedVaultAuthority: WALLET,
    vaultEvidence, walletTokenEvidence
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /independent AMM vault-authority provenance is unavailable/);

  const copiedEvidence = evidence.bindJupiterRouteDestinationVaultEvidence({
    routeBinding, expectedOutputMint: outputMint, expectedVaultAuthority: WALLET,
    vaultEvidence: { ...vaultEvidence }, walletTokenEvidence
  });
  assert.equal(copiedEvidence.ok, false);
  assert.match(copiedEvidence.reason, /independent AMM vault-authority provenance is unavailable/);
});

test("derives deterministic classic SPL associated token address", async () => {
  assert.equal(await evidence.deriveAssociatedTokenAddress(WALLET, MINT), "EZjHMWmqMwdNkqzdE5x9RSRSDsmn3YtbvNbfXQoUMPVg");
});
test("validates classic SPL ATA, wallet authority, mint, program owner and exact amount", async () => {
  const result = await evidence.verifyClassicSplAtaEvidence(await fixture());
  assert.equal(result.ok, true, result.reason); assert.equal(result.amount, "42");
});
test("rejects ATA address not derived from the supplied wallet and mint", async () => {
  const input = await fixture(); input.tokenAccountAddress = WALLET;
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /associated token address/);
});
test("rejects token account with mismatched mint", async () => {
  const input = await fixture(); input.tokenAccountInfo.data = [Buffer.from(new Uint8Array(165)).toString("base64"), "base64"];
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /mint does not match/);
});
test("rejects token account with mismatched wallet authority", async () => {
  const input = await fixture(); const bytes = Buffer.from(input.tokenAccountInfo.data[0], "base64"); bytes.fill(9, 32, 64);
  input.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /authority does not match/);
});
test("rejects token amount mismatch and non-canonical expected amount", async () => {
  const input = await fixture(); input.expectedAmount = "41";
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /amount does not match/);
  input.expectedAmount = "042"; result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /canonical u64/);
});
test("rejects wrong token program owner and wrong mint program owner", async () => {
  const input = await fixture(); input.tokenAccountInfo.owner = WALLET;
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /token account program owner/);
  input.tokenAccountInfo.owner = TOKEN; input.mintAccountInfo.owner = WALLET;
  result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /mint program owner/);
});
test("rejects frozen or uninitialized token accounts and uninitialized mints", async () => {
  const input = await fixture(); let bytes = Buffer.from(input.tokenAccountInfo.data[0], "base64"); bytes[108] = 2;
  input.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /initialized and unfrozen/);
  const fresh = await fixture(); input.tokenAccountInfo = fresh.tokenAccountInfo;
  bytes = Buffer.from(input.mintAccountInfo.data[0], "base64"); bytes[45] = 0;
  input.mintAccountInfo.data = [bytes.toString("base64"), "base64"];
  result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /mint is not initialized/);
});
test("rejects malformed RPC account data and unsupported Token-2022", async () => {
  const input = await fixture(); input.tokenAccountInfo.data = ["AA==", "base64"];
  let result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /data length is unsupported/);
  input.tokenProgramId = WALLET; result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /only the classic SPL Token Program/);
});
test("rejects invalid COption tags", async () => {
  const input = await fixture(); const bytes = Buffer.from(input.tokenAccountInfo.data[0], "base64"); bytes[72] = 2;
  input.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false); assert.match(result.reason, /delegate option tag/);
});

test("rejects delegated token accounts and externally controlled close authority", async () => {
  const delegated = await fixture();
  let token = Buffer.from(delegated.tokenAccountInfo.data[0], "base64");
  token.writeUInt32LE(1, 72);
  token.set(keyBytes(WALLET), 76);
  delegated.tokenAccountInfo.data = [token.toString("base64"), "base64"];
  let result = await evidence.verifyClassicSplAtaEvidence(delegated);
  assert.equal(result.ok, false);
  assert.match(result.reason, /delegated token accounts/);

  const closeable = await fixture();
  token = Buffer.from(closeable.tokenAccountInfo.data[0], "base64");
  token.writeUInt32LE(1, 129);
  token.set(keyBytes(WALLET), 133);
  closeable.tokenAccountInfo.data = [token.toString("base64"), "base64"];
  result = await evidence.verifyClassicSplAtaEvidence(closeable);
  assert.equal(result.ok, false);
  assert.match(result.reason, /close authority/);
});

test("rejects mints with active mint or freeze authority", async () => {
  const mintable = await fixture();
  let mint = Buffer.from(mintable.mintAccountInfo.data[0], "base64");
  mint.writeUInt32LE(1, 0);
  mint.set(keyBytes(WALLET), 4);
  mintable.mintAccountInfo.data = [mint.toString("base64"), "base64"];
  let result = await evidence.verifyClassicSplAtaEvidence(mintable);
  assert.equal(result.ok, false);
  assert.match(result.reason, /mint authority must be disabled/);

  const freezable = await fixture();
  mint = Buffer.from(freezable.mintAccountInfo.data[0], "base64");
  mint.writeUInt32LE(1, 46);
  mint.set(keyBytes(WALLET), 50);
  freezable.mintAccountInfo.data = [mint.toString("base64"), "base64"];
  result = await evidence.verifyClassicSplAtaEvidence(freezable);
  assert.equal(result.ok, false);
  assert.match(result.reason, /freeze authority must be disabled/);
});

test("rejects nonzero payload bytes for absent SPL COption fields", async () => {
  const input = await fixture();
  const token = Buffer.from(input.tokenAccountInfo.data[0], "base64");
  token[76] = 1;
  input.tokenAccountInfo.data = [token.toString("base64"), "base64"];
  const result = await evidence.verifyClassicSplAtaEvidence(input);
  assert.equal(result.ok, false);
  assert.match(result.reason, /delegate absent option contains nonzero bytes/);
});

test("fetches ATA and mint together at confirmed commitment and validates the RPC snapshot", async () => {
  const input = await fixture();
  let called;
  const result = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async (method, params) => {
      called = { method, params };
      return { result: { context: { slot: 123456 }, value: [input.tokenAccountInfo, input.mintAccountInfo] } };
    }
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.slot, 123456);
  assert.equal(result.commitment, "confirmed");
  assert.equal(called.method, "getMultipleAccounts");
  assert.deepEqual(called.params, [[input.tokenAccountAddress, MINT], { encoding: "base64", commitment: "confirmed" }]);
});
test("fails closed when RPC omits either account or its context slot", async () => {
  const missing = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => ({ result: { context: { slot: 10 }, value: [null, null] } })
  });
  assert.equal(missing.ok, false); assert.match(missing.reason, /both ATA and mint/);
  const noSlot = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => ({ result: { context: {}, value: [{}, {}] } })
  });
  assert.equal(noSlot.ok, false); assert.match(noSlot.reason, /context slot/);
});
test("fails closed when RPC transport is absent or rejects", async () => {
  const absent = await evidence.fetchAndVerifyClassicSplAtaEvidence({ wallet: WALLET, mint: MINT, expectedAmount: "42" });
  assert.equal(absent.ok, false); assert.match(absent.reason, /request function, HTTPS rpcUrl, or Worker env/);
  const failed = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => { throw new Error("provider unavailable"); }
  });
  assert.equal(failed.ok, false); assert.equal(failed.reason, "provider unavailable");
});

test("creates a read-only HTTPS JSON-RPC transport and validates the response envelope", async () => {
  const input = await fixture();
  let request;
  const rpcRequest = evidence.createSolanaRpcRequest({
    endpoint: "https://rpc.example.invalid/?api-key=test",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: 1,
        result: { context: { slot: 123456 }, value: [input.tokenAccountInfo, input.mintAccountInfo] }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  const result = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42", rpcRequest
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.source, "solana-json-rpc");
  assert.equal(request.options.method, "POST");
  assert.equal(request.url, "https://rpc.example.invalid/?api-key=test");
  assert.equal(request.options.headers["content-type"], "application/json");
  const body = JSON.parse(request.options.body);
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.method, "getMultipleAccounts");
  assert.deepEqual(body.params, [[input.tokenAccountAddress, MINT], { encoding: "base64", commitment: "confirmed" }]);
});

test("accepts a caller-supplied HTTPS RPC URL without requiring a custom transport", async () => {
  const input = await fixture();
  const result = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42", rpcUrl: "https://rpc.example.invalid",
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: body.id,
        result: { context: { slot: 123457 }, value: [input.tokenAccountInfo, input.mintAccountInfo] }
      }), { status: 200 });
    }
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.slot, 123457);
});

test("rejects insecure RPC endpoints and invalid timeout configuration", () => {
  assert.throws(() => evidence.createSolanaRpcRequest({ endpoint: "http://rpc.example.invalid" }), /HTTPS/);
  assert.throws(() => evidence.createSolanaRpcRequest({ endpoint: "https://user:pass@rpc.example.invalid" }), /credentials/);
  assert.throws(() => evidence.createSolanaRpcRequest({ endpoint: "https://rpc.example.invalid", timeoutMs: 50 }), /timeout/);
});

test("fails closed on HTTP errors, malformed JSON, mismatched IDs and JSON-RPC errors", async () => {
  const cases = [
    [async () => new Response("{}", { status: 503 }), /HTTP request failed/],
    [async () => new Response("not-json", { status: 200 }), /invalid JSON/],
    [async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 999, result: {} }), { status: 200 }), /request ID/],
    [async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -1 } }), { status: 200 }), /JSON-RPC error/],
    [async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1 }), { status: 200 }), /missing result/]
  ];
  for (const [fetchImpl, expected] of cases) {
    const rpcRequest = evidence.createSolanaRpcRequest({ endpoint: "https://rpc.example.invalid", fetchImpl });
    await assert.rejects(() => rpcRequest("getSlot", []), expected);
  }
});

test("rejects non-HTTPS endpoints and non-array RPC params without making a request", async () => {
  let called = false;
  assert.throws(() => evidence.createSolanaRpcRequest({ endpoint: "file:///tmp/rpc" }), /HTTPS/);
  const rpcRequest = evidence.createSolanaRpcRequest({
    endpoint: "https://rpc.example.invalid",
    fetchImpl: async () => { called = true; return new Response("{}"); }
  });
  await assert.rejects(() => rpcRequest("getSlot", {}), /invalid Solana JSON-RPC request/);
  assert.equal(called, false);
});

test("uses the existing Alchemy Worker binding or read-only public mainnet fallback", async () => {
  const input = await fixture();
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    return new Response(JSON.stringify({
      jsonrpc: "2.0", id: body.id,
      result: { context: { slot: 123458 }, value: [input.tokenAccountInfo, input.mintAccountInfo] }
    }), { status: 200 });
  };
  const alchemy = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    env: { ALCHEMY_API_KEY: "test-api-key" }, fetchImpl
  });
  assert.equal(alchemy.ok, true, alchemy.reason);
  assert.equal(calls[0].url, "https://solana-mainnet.g.alchemy.com/v2/test-api-key");
  const fallback = await evidence.fetchAndVerifyClassicSplAtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42", env: {}, fetchImpl
  });
  assert.equal(fallback.ok, true, fallback.reason);
  assert.equal(calls[1].url, "https://api.mainnet-beta.solana.com/");
});

test("prefers an explicit Worker SOLANA_RPC_URL and rejects malformed Alchemy URLs", async () => {
  let calledUrl;
  const rpcRequest = evidence.createSolanaRpcRequestFromEnv({
    env: { SOLANA_RPC_URL: "https://rpc.example.invalid/custom", ALCHEMY_API_KEY: "ignored" },
    fetchImpl: async (url, options) => {
      calledUrl = url;
      const body = JSON.parse(options.body);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 5 }, value: [] } }), { status: 200 });
    }
  });
  await rpcRequest("getSlot", []);
  assert.equal(calledUrl, "https://rpc.example.invalid/custom");
  assert.throws(() => evidence.createSolanaRpcRequestFromEnv({
    env: { ALCHEMY_API_KEY: "https://evil.example/v2/key" }
  }), /Alchemy Solana Mainnet/);
});

const TOKEN_2022 = evidence.TOKEN_2022_PROGRAM_ID;
function tlv(type, value) {
  const out = new Uint8Array(4 + value.length), view = new DataView(out.buffer);
  view.setUint16(0, type, true); view.setUint16(2, value.length, true); out.set(value, 4); return out;
}
function token2022MintData({ unsupported = false } = {}) {
  const base = new Uint8Array(166); base[45] = 1; base[165] = 1;
  const value = new Uint8Array(108), view = new DataView(value.buffer);
  view.setBigUint64(72, 1n, true); view.setBigUint64(80, 100000n, true); view.setUint16(88, 100, true);
  view.setBigUint64(90, 10n, true); view.setBigUint64(98, 100000n, true); view.setUint16(106, 300, true);
  const ext = tlv(unsupported ? 99 : 1, unsupported ? Uint8Array.of(1) : value);
  return Uint8Array.from([...base, ...ext]);
}
function token2022AccountData(mint, wallet, amount = 42n, includeTransferFeeAmount = true) {
  const base = new Uint8Array(166); base.set(keyBytes(mint), 0); base.set(keyBytes(wallet), 32);
  new DataView(base.buffer).setBigUint64(64, amount, true); base[108] = 1; base[165] = 2;
  if (!includeTransferFeeAmount) return base;
  return Uint8Array.from([...base, ...tlv(2, new Uint8Array(8))]);
}
test("fetches and verifies raw Token-2022 ATA and mint RPC evidence with TransferFeeConfig", async () => {
  const ata = await evidence.deriveAssociatedTokenAddress(WALLET, MINT, TOKEN_2022);
  let requested;
  const result = await evidence.fetchAndVerifyToken2022AtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async (method, params) => {
      requested = { method, params };
      return { jsonrpc: "2.0", id: 1, result: { context: { slot: 456789 }, value: [
        accountInfo(TOKEN_2022, token2022AccountData(MINT, WALLET)), accountInfo(TOKEN_2022, token2022MintData())
      ] } };
    }
  });
  assert.equal(result.ok, true, result.reason); assert.equal(result.source, "solana-json-rpc");
  assert.equal(result.slot, 456789); assert.equal(result.tokenProgramId, TOKEN_2022); assert.equal(result.amount, "42");
  assert.equal(result.transferFeeConfig.newer.basisPoints, 300); assert.equal(evidence.isVerifiedToken2022AtaEvidence(result), true);
  assert.equal(requested.method, "getMultipleAccounts"); assert.deepEqual(requested.params[0], [ata, MINT]);
  assert.throws(() => { result.amount = "999"; }, TypeError);
  assert.equal(evidence.isVerifiedToken2022AtaEvidence({ ...result }), false);
});
test("rejects unsupported Token-2022 mint extensions from raw RPC evidence", async () => {
  const result = await evidence.fetchAndVerifyToken2022AtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => ({ result: { context: { slot: 456790 }, value: [
      accountInfo(TOKEN_2022, token2022AccountData(MINT, WALLET)), accountInfo(TOKEN_2022, token2022MintData({ unsupported: true }))
    ] } })
  });
  assert.equal(result.ok, false); assert.match(result.reason, /unsupported extension/i);
});
test("rejects Token-2022 RPC evidence with a wrong program owner or mismatched amount", async () => {
  const response = async (owner, amount) => evidence.fetchAndVerifyToken2022AtaEvidence({
    wallet: WALLET, mint: MINT, expectedAmount: "42",
    rpcRequest: async () => ({ result: { context: { slot: 456791 }, value: [
      accountInfo(owner, token2022AccountData(MINT, WALLET, amount)), accountInfo(TOKEN_2022, token2022MintData())
    ] } })
  });
  const wrongOwner = await response(TOKEN, 42n);
  assert.equal(wrongOwner.ok, false); assert.match(wrongOwner.reason, /canonical Token-2022 program/);
  const wrongAmount = await response(TOKEN_2022, 41n);
  assert.equal(wrongAmount.ok, false); assert.match(wrongAmount.reason, /amount does not match/);
});


function wrappedSolFixture(amount = 5000n, reserve = 2039280n, slot = 123456) {
  const ata = "EZjHMWmqMwdNkqzdE5x9RSRSDsmn3YtbvNbfXQoUMPVg";
  const token = new Uint8Array(165);
  token.set(keyBytes(MINT), 0);
  token.set(keyBytes(WALLET), 32);
  const view = new DataView(token.buffer);
  view.setBigUint64(64, amount, true);
  token[108] = 1;
  view.setUint32(109, 1, true);
  view.setBigUint64(113, reserve, true);
  const mintData = new Uint8Array(82);
  mintData[44] = 9;
  mintData[45] = 1;
  const info = accountInfo(TOKEN, token);
  info.lamports = Number(amount + reserve);
  const mintInfo = accountInfo(TOKEN, mintData);
  return { ata, tokenAccountInfo: info, mintAccountInfo: mintInfo, slot };
}

async function rpcWsolEvidence(amount, slot = 123456) {
  const fixture = wrappedSolFixture(BigInt(amount), 2039280n, slot);
  return evidence.fetchAndVerifyWrappedSolAtaEvidence({
    wallet: WALLET,
    rpcRequest: async () => ({ result: { context: { slot }, value: [fixture.tokenAccountInfo, fixture.mintAccountInfo] } })
  });
}

test("derives and verifies the bot's native WSOL ATA with lamports, reserve and token amount bound", async () => {
  const fixture = wrappedSolFixture();
  assert.equal(await evidence.deriveAssociatedTokenAddress(WALLET, MINT), fixture.ata);
  let request;
  const result = await evidence.fetchAndVerifyWrappedSolAtaEvidence({
    wallet: WALLET,
    rpcRequest: async (method, params) => {
      request = { method, params };
      return { result: { context: { slot: fixture.slot }, value: [fixture.tokenAccountInfo, fixture.mintAccountInfo] } };
    }
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.amount, "5000");
  assert.equal(result.lamports, "2044280");
  assert.equal(result.rentExemptReserveLamports, "2039280");
  assert.equal(result.slot, fixture.slot);
  assert.equal(result.commitment, "confirmed");
  assert.equal(evidence.isVerifiedWrappedSolAtaEvidence(result), true);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(request.method, "getMultipleAccounts");
  assert.deepEqual(request.params, [[fixture.ata, MINT], { encoding: "base64", commitment: "confirmed" }]);
});

test("fails closed when WSOL native flag, reserve, amount, owner or account presence is invalid", async () => {
  const make = async mutate => {
    const fixture = wrappedSolFixture();
    mutate?.(fixture);
    return evidence.fetchAndVerifyWrappedSolAtaEvidence({
      wallet: WALLET,
      rpcRequest: async () => ({ result: { context: { slot: fixture.slot }, value: [fixture.tokenAccountInfo, fixture.mintAccountInfo] } })
    });
  };
  let result = await make(f => {
    const bytes = Buffer.from(f.tokenAccountInfo.data[0], "base64");
    bytes.writeUInt32LE(0, 109); bytes.fill(0, 113, 121);
    f.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /not marked native/);

  result = await make(f => { f.tokenAccountInfo.lamports += 1; });
  assert.equal(result.ok, false);
  assert.match(result.reason, /lamports minus native rent-exempt reserve/);

  result = await make(f => {
    const bytes = Buffer.from(f.tokenAccountInfo.data[0], "base64");
    bytes.writeBigUInt64LE(0n, 113);
    f.tokenAccountInfo.data = [bytes.toString("base64"), "base64"];
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /reserve is missing or invalid/);

  result = await make(f => { f.tokenAccountInfo.owner = WALLET; });
  assert.equal(result.ok, false);
  assert.match(result.reason, /program owner/);

  result = await evidence.fetchAndVerifyWrappedSolAtaEvidence({
    wallet: WALLET, rpcRequest: async () => ({ result: { context: { slot: 1 }, value: [null, null] } })
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /canonical WSOL mint account/);
});

test("requires specialized native WSOL evidence before binding a WSOL Jupiter source route", async () => {
  const fixture = wrappedSolFixture(5000n);
  const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const sourceAta = fixture.ata;
  const destinationAta = await evidence.deriveAssociatedTokenAddress(WALLET, outputMint);
  const sourceEvidence = await evidence.fetchAndVerifyWrappedSolAtaEvidence({
    wallet: WALLET,
    rpcRequest: async () => ({ result: { context: { slot: fixture.slot }, value: [fixture.tokenAccountInfo, fixture.mintAccountInfo] } })
  });
  const userDestinationEvidence = await rpcAtaEvidence(outputMint, destinationAta, "0", fixture.slot);
  const routeBinding = {
    ok: true, accountBindingsVerified: true,
    resolvedAccounts: [TOKEN, WALLET, sourceAta, destinationAta, "DestinationVault111111111111111111111111111", outputMint, "FeeAccount11111111111111111111111111111111", "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf", "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
    decodedInstruction: { instruction: "route", inAmount: "5000" }
  };
  const result = evidence.bindJupiterRouteWalletTokenEvidence({
    routeBinding, walletPublicKey: WALLET, expectedInputMint: MINT, expectedOutputMint: outputMint,
    sourceEvidence, userDestinationEvidence
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.walletTokenEvidenceBound, true);
  assert.equal(result.sourceBalanceCoversInput, true);
  assert.equal(result.sharedRpcContextSlot, fixture.slot);
  assert.equal(result.executionApproved, false);

  const genericOnly = await rpcAtaEvidence(MINT, sourceAta, "5000", fixture.slot);
  const rejected = evidence.bindJupiterRouteWalletTokenEvidence({
    routeBinding, walletPublicKey: WALLET, expectedInputMint: MINT, expectedOutputMint: outputMint,
    sourceEvidence: genericOnly, userDestinationEvidence
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /not verified confirmed classic SPL ATA evidence/);
});


test("fails closed when TransferFeeConfig mint and TransferFeeAmount account extensions disagree", async () => {
  const cases = [
    { account: token2022AccountData(MINT, WALLET, 42n, false), mint: token2022MintData() },
    { account: token2022AccountData(MINT, WALLET), mint: token2022MintData().slice(0, 166) }
  ];
  for (const item of cases) {
    const result = await evidence.fetchAndVerifyToken2022AtaEvidence({
      wallet: WALLET, mint: MINT, expectedAmount: "42",
      rpcRequest: async () => ({ result: { context: { slot: 456792 }, value: [
        accountInfo(TOKEN_2022, item.account), accountInfo(TOKEN_2022, item.mint)
      ] } })
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /inconsistent/);
  }
});
