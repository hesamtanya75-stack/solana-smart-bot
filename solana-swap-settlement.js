/**
 * Read-only validation of finalized swap balance deltas from getTransaction metadata.
 * This is provider-parsed evidence, not cryptographic proof of provider completeness.
 * It does not sign, submit, or authorize a transaction.
 */
import { isValidSolanaPublicKey, isValidSolanaSignature } from "./solana-wallet-reconciliation.js";
import { reconcileFinalizedSignature } from "./solana-signature-reconciler.js";

const AMOUNT_PATTERN = /^[1-9][0-9]{0,39}$/;

function parsePublicRpcUrl(value, label) {
  let url;
  try { url = new URL(value); } catch {
    throw new TypeError(label + " RPC URL is invalid");
  }
  const host = url.hostname.toLowerCase();
  const labels = host.split(".");
  const isIpv4Literal = labels.length === 4 && labels.every(part => /^[0-9]+$/.test(part));
  if (url.protocol !== "https:" || url.username || url.password ||
      url.hash || url.port || !host.includes(".") || host.endsWith(".") || isIpv4Literal ||
      host.startsWith("[") || host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") ||
      host.endsWith(".test")) {
    throw new TypeError(label + " RPC URL must be a public HTTPS endpoint");
  }
  return url;
}

async function readBoundedResponseText(response, maxBytes) {
  const reader = response?.body?.getReader?.();
  // Text-only adapters are used by injected unit-test fetch doubles. Native fetch
  // Responses always expose a body stream, which is the production code path.
  if (!reader) {
    if (response?.body !== undefined || typeof response?.text !== "function") {
      throw new Error("Finalized transaction RPC response body is unavailable");
    }
    const raw = await response.text();
    if (new TextEncoder().encode(raw).byteLength > maxBytes) {
      throw new Error("Finalized transaction RPC response exceeds the safe size limit");
    }
    return raw;
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error("Invalid RPC response stream");
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Finalized transaction RPC response exceeds the safe size limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (String(error?.message || error).includes("safe size limit")) throw error;
    throw new Error("Finalized transaction RPC response could not be read");
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("Finalized transaction RPC response was not valid UTF-8"); }
}

function parseAccountKey(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) return value.pubkey;
  return null;
}

function aggregateOwnerMintBalances(rows, accountKeys, owner) {
  if (!Array.isArray(rows)) throw new TypeError("Finalized transaction token-balance metadata is missing");
  const seenIndexes = new Set();
  const balances = new Map();
  const accountIdentities = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        !Number.isSafeInteger(row.accountIndex) || row.accountIndex < 0 ||
        row.accountIndex >= accountKeys.length || seenIndexes.has(row.accountIndex) ||
        !isValidSolanaPublicKey(parseAccountKey(accountKeys[row.accountIndex])) ||
        !isValidSolanaPublicKey(row.mint) || !isValidSolanaPublicKey(row.owner) ||
        !row.uiTokenAmount || typeof row.uiTokenAmount !== "object" ||
        typeof row.uiTokenAmount.amount !== "string" || !/^\d{1,40}$/.test(row.uiTokenAmount.amount) ||
        !Number.isInteger(row.uiTokenAmount.decimals) || row.uiTokenAmount.decimals < 0 ||
        row.uiTokenAmount.decimals > 18) {
      throw new TypeError("Finalized transaction token-balance metadata is malformed");
    }
    seenIndexes.add(row.accountIndex);
    accountIdentities.set(row.accountIndex, { mint: row.mint, owner: row.owner });
    if (row.owner !== owner) continue;
    const current = balances.get(row.mint);
    if (current && current.decimals !== row.uiTokenAmount.decimals) {
      throw new TypeError("Finalized transaction mint decimals are inconsistent");
    }
    balances.set(row.mint, {
      decimals: row.uiTokenAmount.decimals,
      amount: (current ? current.amount : 0n) + BigInt(row.uiTokenAmount.amount)
    });
  }
  return { balances, accountIdentities };
}

export function verifyFinalizedSwapSettlement(input) {
  try {
    // Keep destructuring inside the fail-closed boundary: a hostile Proxy can
    // throw from its get trap before a destructured parameter enters the body.
    const { transaction, expected } = input ?? {};
    if (!expected || typeof expected !== "object" || Array.isArray(expected) ||
        !isValidSolanaSignature(expected.signature) ||
        !isValidSolanaPublicKey(expected.owner) ||
        !isValidSolanaPublicKey(expected.inputMint) ||
        !isValidSolanaPublicKey(expected.outputMint) ||
        expected.inputMint === expected.outputMint ||
        typeof expected.inputAmountAtomic !== "string" || !AMOUNT_PATTERN.test(expected.inputAmountAtomic) ||
        typeof expected.minimumOutputAtomic !== "string" || !AMOUNT_PATTERN.test(expected.minimumOutputAtomic) ||
        (expected.maxFeeLamports !== undefined &&
          (typeof expected.maxFeeLamports !== "string" || !AMOUNT_PATTERN.test(expected.maxFeeLamports)))) {
      return { ok: false, reason: "Expected swap settlement binding is invalid" };
    }
    if (!transaction || typeof transaction !== "object" || Array.isArray(transaction) ||
        !Number.isSafeInteger(transaction.slot) || transaction.slot < 1 ||
        !transaction.transaction || !Array.isArray(transaction.transaction.signatures) ||
        transaction.transaction.signatures[0] !== expected.signature ||
        !transaction.transaction.message || !Array.isArray(transaction.transaction.message.accountKeys) ||
        !transaction.meta || transaction.meta.err !== null ||
        !Number.isSafeInteger(transaction.meta.fee) || transaction.meta.fee < 0) {
      return { ok: false, reason: "Finalized transaction identity or execution metadata is invalid" };
    }
    if (expected.maxFeeLamports !== undefined &&
        BigInt(transaction.meta.fee) > BigInt(expected.maxFeeLamports)) {
      return { ok: false, reason: "Finalized transaction fee exceeds the order fee limit" };
    }
    const accountKeys = transaction.transaction.message.accountKeys;
    if (accountKeys.length < 1 || accountKeys.length > 256 ||
        !accountKeys.some(key =>
          parseAccountKey(key) === expected.owner &&
          key && typeof key === "object" && !Array.isArray(key) && key.signer === true)) {
      return { ok: false, reason: "Expected wallet is not a verified transaction signer" };
    }
    const preResult = aggregateOwnerMintBalances(transaction.meta.preTokenBalances, accountKeys, expected.owner);
    const postResult = aggregateOwnerMintBalances(transaction.meta.postTokenBalances, accountKeys, expected.owner);
    for (const [accountIndex, before] of preResult.accountIdentities) {
      const after = postResult.accountIdentities.get(accountIndex);
      if (after && (after.mint !== before.mint || after.owner !== before.owner)) {
        return { ok: false, reason: "Token account mint or owner identity changed within the finalized transaction" };
      }
    }
    const pre = preResult.balances;
    const post = postResult.balances;
    const preInput = pre.get(expected.inputMint);
    const postInput = post.get(expected.inputMint);
    const preOutput = pre.get(expected.outputMint);
    const postOutput = post.get(expected.outputMint);
    if ((!preInput && !postInput) || (!preOutput && !postOutput) ||
        (preInput && postInput && preInput.decimals !== postInput.decimals) ||
        (preOutput && postOutput && preOutput.decimals !== postOutput.decimals)) {
      return { ok: false, reason: "Expected mint balance metadata is missing or inconsistent" };
    }
    const inputBefore = preInput?.amount ?? 0n;
    const inputAfter = postInput?.amount ?? 0n;
    const outputBefore = preOutput?.amount ?? 0n;
    const outputAfter = postOutput?.amount ?? 0n;
    if (inputBefore < inputAfter || inputBefore - inputAfter !== BigInt(expected.inputAmountAtomic)) {
      return { ok: false, reason: "Finalized transaction input-token debit does not match the order" };
    }
    if (outputAfter < outputBefore || outputAfter - outputBefore < BigInt(expected.minimumOutputAtomic)) {
      return { ok: false, reason: "Finalized transaction output-token credit is below the required minimum" };
    }
    return Object.freeze({
      ok: true,
      mode: "finalized-swap-settlement-verification",
      execution: "not-authorized",
      evidenceClass: "provider-parsed-finalized-transaction-delta",
      signature: expected.signature,
      owner: expected.owner,
      slot: transaction.slot,
      inputMint: expected.inputMint,
      inputDebitAtomic: (inputBefore - inputAfter).toString(),
      outputMint: expected.outputMint,
      outputCreditAtomic: (outputAfter - outputBefore).toString(),
      feeLamports: transaction.meta.fee,
      attribution: "transaction metadata balance deltas; provider completeness is not cryptographically proven",
      swapInstructionVerified: false,
      providerCompletenessVerified: false,
      accountOwnershipCryptographicallyVerified: false,
      proofScope: "owner-mint balance deltas only; no swap-program execution or CPI-route verification"
    });
  } catch {
    return { ok: false, reason: "Finalized swap settlement verification failed closed" };
  }
}

/**
 * Fetches a bounded getTransaction response at finalized commitment.
 * The returned object is still provider data and must pass the verifier above.
 */
export async function fetchFinalizedSwapTransaction({
  signature, rpcUrl, fetchImpl = fetch, timeoutMs = 7000
}) {
  if (!isValidSolanaSignature(signature)) {
    throw new TypeError("A valid Solana transaction signature is required");
  }
  if (typeof rpcUrl !== "string" || typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    throw new TypeError("Finalized transaction fetch configuration is invalid");
  }
  const url = parsePublicRpcUrl(rpcUrl, "Finalized transaction");
  let response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "finalized-swap-settlement",
        method: "getTransaction",
        params: [signature, {
          commitment: "finalized",
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 0
        }]
      }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error"
    });
  } catch {
    throw new Error("Finalized transaction RPC request failed or timed out");
  }
  if (!response?.ok) {
    throw new Error("Finalized transaction RPC returned HTTP " +
      (Number.isInteger(response?.status) ? response.status : "unknown"));
  }
  const declaredLength = response.headers?.get?.("Content-Length");
  if (declaredLength !== null && declaredLength !== undefined &&
      (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 1_048_576)) {
    throw new Error("Finalized transaction RPC response exceeds the safe size limit");
  }
  const raw = await readBoundedResponseText(response, 1_048_576);
  let payload;
  try { payload = JSON.parse(raw); }
  catch { throw new Error("Finalized transaction RPC returned invalid JSON"); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.jsonrpc !== "2.0" || payload.id !== "finalized-swap-settlement" ||
      payload.error || !Object.prototype.hasOwnProperty.call(payload, "result") ||
      !payload.result || typeof payload.result !== "object" || Array.isArray(payload.result)) {
    throw new Error("Finalized transaction RPC response envelope is invalid");
  }
  return payload.result;
}


/**
 * Reconcile signature finality first, then fetch its finalized transaction.
 * The ledger must still verify the returned transaction against its stored
 * settlement binding before it can commit status=confirmed.
 */
export async function reconcileFinalizedSwapSettlement({
  signature, rpcUrl, fetchImpl = fetch, now = Date.now, timeoutMs = 7000
}) {
  if (typeof rpcUrl !== "string") {
    throw new TypeError("Finalized settlement RPC URL is invalid");
  }
  const validatedUrl = parsePublicRpcUrl(rpcUrl, "Finalized settlement");
  const safeRpcUrl = validatedUrl.toString();
  const status = await reconcileFinalizedSignature({
    signature, rpcUrl: safeRpcUrl, fetchImpl, now, timeoutMs
  });
  if (status.outcome !== "confirmed") return status;
  const transaction = await fetchFinalizedSwapTransaction({
    signature, rpcUrl: safeRpcUrl, fetchImpl, timeoutMs
  });
  if (transaction.slot !== status.slot) {
    throw new Error("Finalized transaction slot does not match signature status");
  }
  return Object.freeze({ ...status, transaction });
}
