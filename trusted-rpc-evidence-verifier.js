"use strict";

/*
 * Trusted RPC evidence verifier.
 *
 * This verifies signed collector/provider attestations against an explicit
 * pinned trust policy. Ordinary JSON-RPC over HTTPS does not provide these
 * signatures. A passing result proves only that trusted attestation keys
 * signed matching evidence; it does not independently prove on-chain truth.
 */

const MAX_EVIDENCE_ITEMS = 8;
const MAX_ACCOUNT_DATA_BYTES = 1024 * 1024;
const MAX_FUTURE_SKEW_MS = 30_000;

function fail(reason) {
  return Object.freeze({ ok: false, reason: String(reason || "trusted RPC evidence rejected") });
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function canonicalize(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number in attestation payload");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  if (!isPlainObject(value)) throw new Error("attestation payload must contain only plain JSON values");
  const keys = Object.keys(value).sort();
  return "{" + keys.map(key => JSON.stringify(key) + ":" + canonicalize(value[key])).join(",") + "}";
}

function decodeCanonicalBase64(value, expectedLength) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("attestation base64 is not canonical");
  }
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("attestation base64 is not canonical");
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  if (expectedLength !== undefined && bytes.length !== expectedLength) {
    throw new Error("attestation key or signature length is invalid");
  }
  return bytes;
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function validatePolicy(policy) {
  if (!isPlainObject(policy) || !Array.isArray(policy.providers)) {
    throw new Error("trusted RPC policy and provider registry are required");
  }
  const quorum = policy.quorum;
  if (!Number.isInteger(quorum) || quorum < 2 || quorum > policy.providers.length) {
    throw new Error("trusted RPC quorum must be at least two configured providers");
  }
  if (policy.providers.length > MAX_EVIDENCE_ITEMS) throw new Error("trusted RPC provider registry is too large");
  const providerIds = new Set();
  const operatorIds = new Set();
  const publicKeys = new Set();
  const providers = new Map();
  for (const item of policy.providers) {
    if (!isPlainObject(item) || typeof item.providerId !== "string" || !item.providerId ||
        typeof item.operatorId !== "string" || !item.operatorId) {
      throw new Error("trusted RPC provider identity is invalid");
    }
    if (providerIds.has(item.providerId)) throw new Error("duplicate trusted RPC provider identity");
    if (operatorIds.has(item.operatorId)) throw new Error("provider operators must be independently identified");
    const publicKey = decodeCanonicalBase64(item.publicKeyBase64, 32);
    if (publicKeys.has(item.publicKeyBase64)) {
      throw new Error("trusted RPC providers must use distinct attestation public keys");
    }
    publicKeys.add(item.publicKeyBase64);
    providerIds.add(item.providerId);
    operatorIds.add(item.operatorId);
    providers.set(item.providerId, { providerId: item.providerId, operatorId: item.operatorId, publicKey });
  }
  return { quorum, providers };
}

function attestationPayload(item) {
  return {
    providerId: item.providerId,
    operatorId: item.operatorId,
    method: item.method,
    params: item.params,
    commitment: item.commitment,
    contextSlot: item.contextSlot,
    observedAtMs: item.observedAtMs,
    account: {
      pubkey: item.account?.pubkey,
      owner: item.account?.owner,
      dataBase64: item.account?.dataBase64
    }
  };
}

async function verifySignature(publicKeyBytes, signatureBytes, payloadBytes) {
  if (!globalThis.crypto?.subtle) throw new Error("WebCrypto Ed25519 verification is unavailable");
  let key;
  try {
    key = await globalThis.crypto.subtle.importKey(
      "raw", publicKeyBytes, { name: "Ed25519" }, false, ["verify"]
    );
  } catch {
    throw new Error("trusted RPC attestation public key is invalid or unsupported");
  }
  try {
    return await globalThis.crypto.subtle.verify(
      { name: "Ed25519" }, key, signatureBytes, payloadBytes
    );
  } catch {
    return false;
  }
}

async function verifyTrustedRpcEvidence({
  evidence,
  policy,
  expectedRequest,
  nowMs,
  maxObservedAgeMs = 60_000,
  maxSlotSkew = 2
} = {}) {
  try {
    const trust = validatePolicy(policy);
    if (!Array.isArray(evidence) || evidence.length < trust.quorum ||
        evidence.length > MAX_EVIDENCE_ITEMS) {
      throw new Error("trusted RPC evidence does not satisfy configured quorum size");
    }
    if (!isPlainObject(expectedRequest) ||
        expectedRequest.method !== "getAccountInfo" ||
        !isPlainObject(expectedRequest.params) ||
        typeof expectedRequest.params.pubkey !== "string") {
      throw new Error("expected finalized getAccountInfo request is required");
    }
    if (expectedRequest.minContextSlot !== undefined &&
        (!Number.isSafeInteger(expectedRequest.minContextSlot) || expectedRequest.minContextSlot < 0)) {
      throw new Error("expected RPC minimum context slot is invalid");
    }
    if (!Number.isSafeInteger(nowMs) || nowMs < 0 ||
        !Number.isSafeInteger(maxObservedAgeMs) || maxObservedAgeMs < 0 ||
        !Number.isSafeInteger(maxSlotSkew) || maxSlotSkew < 0) {
      throw new Error("trusted RPC evidence time or slot policy is invalid");
    }

    const request = {
      method: "getAccountInfo",
      params: {
        pubkey: expectedRequest.params.pubkey,
        encoding: "base64",
        commitment: "finalized"
      }
    };
    if (expectedRequest.params.encoding !== "base64" ||
        expectedRequest.params.commitment !== "finalized" ||
        canonicalize({ method: expectedRequest.method, params: expectedRequest.params }) !== canonicalize(request)) {
      throw new Error("expected RPC request must exactly match canonical finalized account request");
    }

    const seenProviders = new Set();
    const seenOperators = new Set();
    const verified = [];
    for (const item of evidence) {
      if (!isPlainObject(item)) throw new Error("trusted RPC evidence item is malformed");
      const provider = trust.providers.get(item.providerId);
      if (!provider || provider.operatorId !== item.operatorId) {
        throw new Error("RPC evidence provider is not in the pinned trust policy");
      }
      if (seenProviders.has(item.providerId) || seenOperators.has(item.operatorId)) {
        throw new Error("duplicate RPC provider or operator evidence");
      }
      if (item.method !== request.method ||
          canonicalize(item.params) !== canonicalize(request.params) ||
          item.commitment !== "finalized") {
        throw new Error("RPC evidence request or commitment does not match policy");
      }
      if (!Number.isSafeInteger(item.contextSlot) || item.contextSlot < 0 ||
          !Number.isSafeInteger(item.observedAtMs) || item.observedAtMs < 0) {
        throw new Error("RPC evidence context slot or observation time is invalid");
      }
      if (item.contextSlot < (expectedRequest.minContextSlot === undefined ? 0 : expectedRequest.minContextSlot)) {
        throw new Error("RPC evidence context slot is below required minimum");
      }
      if (item.observedAtMs > nowMs + MAX_FUTURE_SKEW_MS ||
          nowMs - item.observedAtMs > maxObservedAgeMs) {
        throw new Error("RPC evidence observation is stale or from the future");
      }
      if (!isPlainObject(item.account) ||
          item.account.pubkey !== request.params.pubkey ||
          typeof item.account.owner !== "string" || !item.account.owner) {
        throw new Error("RPC account identity or owner is invalid");
      }
      const accountBytes = decodeCanonicalBase64(item.account.dataBase64);
      if (accountBytes.length > MAX_ACCOUNT_DATA_BYTES) {
        throw new Error("RPC account data exceeds configured size limit");
      }
      const signature = decodeCanonicalBase64(item.signatureBase64, 64);
      const payload = new TextEncoder().encode(canonicalize(attestationPayload(item)));
      if (!await verifySignature(provider.publicKey, signature, payload)) {
        throw new Error("RPC evidence attestation signature is invalid");
      }
      seenProviders.add(item.providerId);
      seenOperators.add(item.operatorId);
      verified.push({
        providerId: item.providerId,
        operatorId: item.operatorId,
        contextSlot: item.contextSlot,
        observedAtMs: item.observedAtMs,
        owner: item.account.owner,
        dataBase64: item.account.dataBase64
      });
    }

    if (verified.length < trust.quorum) throw new Error("independent trusted RPC quorum was not reached");
    const minSlot = Math.min(...verified.map(item => item.contextSlot));
    const maxSlot = Math.max(...verified.map(item => item.contextSlot));
    if (maxSlot - minSlot > maxSlotSkew) throw new Error("trusted RPC provider context slots disagree");
    const first = verified[0];
    for (const item of verified.slice(1)) {
      if (item.owner !== first.owner || item.dataBase64 !== first.dataBase64) {
        throw new Error("trusted RPC providers disagree on account owner or raw data");
      }
    }

    return deepFreeze({
      ok: true,
      reason: "ok",
      method: request.method,
      params: request.params,
      commitment: "finalized",
      accountPubkey: request.params.pubkey,
      accountOwner: first.owner,
      accountDataBase64: first.dataBase64,
      minContextSlot: minSlot,
      maxContextSlot: maxSlot,
      providerCount: verified.length,
      operatorCount: seenOperators.size,
      providerEvidence: verified
    });
  } catch (error) {
    return fail(error?.message || error);
  }
}

module.exports = { verifyTrustedRpcEvidence };
