import { isAcceptableRugCheckScore } from "./rugcheck-score.js";
export { PaperStateCoordinator } from "./paper-state-coordinator.js";
export { LiveOrderLedgerObject } from "./live-order-ledger-object.js";
import { resolveSolanaRpcEndpoints } from "./solana-rpc-config.js";
import { fetchJupiterQuote } from "./jupiter-quote-client.js";
import { atomicUnitRatioToNumber, comparePaperPrices } from "./paper-price-agreement.js";
import { fetchTrustedTimeV2Attestation } from "./trusted-time-gateway-v2-client.js";
import { evaluateTrustedTimeQuoteWindow } from "./trusted-time-quote-window.js";
import { prepareLiveOrderEvidence } from "./live-order-evidence-service.js";
import { parseLiveOrderEvidenceRequest } from "./live-order-evidence-request.js";
import { reconcileWalletReadOnly } from "./solana-wallet-reconciliation.js";
import { parseRpcBatchResponse, parseRpcSingleResponse } from "./solana-rpc-response.js";
import { calculateCompleteHolderConcentration } from "./holder-concentration.js";
import { buildCompleteHolderEnumeration } from "./holder-enumeration.js";
export { MfaRateLimiter } from "./mfa-rate-limiter.js";

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
// Paper-only fill assumptions. These are simulation safeguards, not live-order settings.
const SLIPPAGE_PCT = 1;
const MIN_SELL_RETURN = 0.70;
const PAPER_BUY_USDC_ATOMIC = "5000000";
const PAPER_QUOTE_MAX_AGE_MS = 15000;
// Hard cap for simultaneous simulated positions; this never authorizes live orders.
const MAX_OPEN_POSITIONS = 10;
const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DEFAULT_STATE = {
  balance: 100,
  trades: [],
  autoEnabled: false,
  paused: false,
  scannedMints: [],
  deferredMints: [],
  lastRunAt: null,
  lastMessage: "بۆتی سێرڤەر ئامادەیە؛ کڕینی خۆکار ناچالاکە.",
  lastScanReport: [],
  updatedAt: null
};
const RISKY_EXTENSIONS = new Set([6, 9, 12, 14, 26]);
let rpcCursor = 0;
let rpcDiagnostics = { successes: [], errors: [] };

function getRpcEndpoints(env) {
  const resolved = resolveSolanaRpcEndpoints(env);
  const preferred = resolved.endpoints.filter(endpoint => !endpoint.fallback);
  const fallbacks = resolved.endpoints.filter(endpoint => endpoint.fallback);
  if (fallbacks.length) {
    const offset = rpcCursor++ % fallbacks.length;
    const rotated = fallbacks.slice(offset).concat(fallbacks.slice(0, offset));
    return { endpoints: preferred.concat(rotated), errors: resolved.errors };
  }
  return { endpoints: preferred, errors: resolved.errors };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}
function cleanState(value) {
  const s = value && typeof value === "object" ? value : {};
  return {
    ...DEFAULT_STATE,
    ...s,
    balance: Number.isFinite(Number(s.balance)) && Number(s.balance) >= 0 ? Number(s.balance) : 100,
    trades: Array.isArray(s.trades) ? s.trades.slice(-500) : [],
    autoEnabled: s.autoEnabled === true,
    paused: s.paused === true,
    scannedMints: Array.isArray(s.scannedMints) ? s.scannedMints.slice(-1000) : [],
    deferredMints: Array.isArray(s.deferredMints) ? s.deferredMints.slice(-1000) : [],
    lastScanReport: Array.isArray(s.lastScanReport) ? s.lastScanReport.slice(-20) : []
  };
}
const STATE_VERSION = Symbol("paperStateVersion");
async function coordinatorRequest(env, path, body) {
  if (!env.PAPER_STATE_COORDINATOR) throw new Error("Paper State Coordinator binding is unavailable");
  const id = env.PAPER_STATE_COORDINATOR.idFromName("paper-state");
  const stub = env.PAPER_STATE_COORDINATOR.get(id);
  const response = await stub.fetch("https://paper-state.internal/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "Paper State Coordinator request failed");
    error.status = response.status;
    throw error;
  }
  return result;
}
async function authRateLimitRequest(env, path, body) {
  if (!env.AUTH_RATE_LIMITER) {
    const error = new Error("Authentication rate limiter binding is unavailable");
    error.status = 503;
    throw error;
  }
  try {
    const id = env.AUTH_RATE_LIMITER.idFromName("auth-rate-limit");
    const stub = env.AUTH_RATE_LIMITER.get(id);
    const response = await stub.fetch("https://auth-rate-limit.internal" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || "Authentication rate limiter request failed");
      error.status = response.status;
      throw error;
    }
    return result;
  } catch (error) {
    if (error?.status) throw error;
    const unavailable = new Error("Authentication rate limiter is unavailable");
    unavailable.status = 503;
    throw unavailable;
  }
}

async function liveOrderLedgerRequest(env, path, body) {
  if (!env.LIVE_ORDER_LEDGER) {
    const error = new Error("Live Order Ledger binding is unavailable");
    error.status = 503;
    throw error;
  }
  const id = env.LIVE_ORDER_LEDGER.idFromName("live-order-evidence");
  const stub = env.LIVE_ORDER_LEDGER.get(id);
  const response = await stub.fetch("https://live-order-ledger.internal" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  let result;
  try { result = await response.json(); }
  catch { throw Object.assign(new Error("Live Order Ledger returned an invalid response"), { status: 503 }); }
  if (!response.ok) {
    const error = new Error(result.error || result.reason || "Live Order Ledger request failed");
    error.status = response.status;
    error.result = result;
    throw error;
  }
  return result;
}
async function readStoredState(env) {
  const snapshot = await coordinatorRequest(env, "snapshot");
  if (!snapshot.initialized || !snapshot.state) return null;
  const state = cleanState(snapshot.state);
  Object.defineProperty(state, STATE_VERSION, { value: snapshot.version, writable: true });
  return state;
}
async function readState(env) {
  return (await readStoredState(env)) || cleanState(null);
}
async function saveState(env, state) {
  const expectedVersion = state[STATE_VERSION];
  const candidate = cleanState(state);
  candidate.updatedAt = new Date().toISOString();
  if (Number.isSafeInteger(expectedVersion)) {
    const result = await coordinatorRequest(env, "commit", { expectedVersion, state: candidate });
    Object.defineProperty(state, STATE_VERSION, { value: result.version, writable: true });
    return result;
  }
  const result = await coordinatorRequest(env, "import", candidate);
  Object.defineProperty(state, STATE_VERSION, { value: result.version, writable: true });
  return result;
}
async function patchPaperState(env, patch) {
  const snapshot = await coordinatorRequest(env, "snapshot");
  if (!snapshot.initialized) {
    const initial = { ...cleanState(null), ...patch };
    try {
      await coordinatorRequest(env, "import", initial);
      return { ok: true, state: initial, version: 1 };
    } catch (error) {
      if (error.status !== 409) throw error;
    }
  }
  return coordinatorRequest(env, "patch", patch);
}
async function authorized(request, env) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const session = await env.BOT_STATE.get("session:" + token, "json");
  if (!session || !(session.expiresAt > Date.now())) return false;
  const profile = await readProfile(env);
  return Number(session.authVersion || 0) === Number(profile.authVersion || 0);
}
async function authorizedFreshMfa(request, env) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const session = await env.BOT_STATE.get("session:" + token, "json");
  if (!session || !(session.expiresAt > Date.now()) || session.mfaVerified !== true) return false;
  const verifiedAt = Number(session.mfaVerifiedAt || 0);
  if (!Number.isFinite(verifiedAt) || verifiedAt <= 0 || verifiedAt > Date.now() + 30000 ||
      Date.now() - verifiedAt > 5 * 60 * 1000) return false;
  const profile = await readProfile(env);
  return profile.totpEnabled === true && Number(session.authVersion || 0) === Number(profile.authVersion || 0);
}
async function rpc(method, params, env) {
  const resolved = getRpcEndpoints(env);
  const errors = [...resolved.errors];
  for (const endpoint of resolved.endpoints) {
    try {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(7000)
      });
      if (!response.ok) {
        const retryAfter = response.headers.get("Retry-After");
        throw new Error("HTTP " + response.status + (retryAfter ? " (Retry-After " + retryAfter + "s)" : ""));
      }
      const data = await response.json();
      // Validate the JSON-RPC envelope before trusting a provider response.
      // A 200 HTTP response alone is not evidence that this is our RPC result.
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          data.jsonrpc !== "2.0" || data.id !== 1) {
        throw new Error("RPC response envelope invalid");
      }
      if (data.error) throw new Error("RPC returned an error");
      if (!Object.prototype.hasOwnProperty.call(data, "result")) throw new Error("RPC result missing");
      rpcDiagnostics.successes.push(endpoint.label);
      return data.result;
    } catch (error) {
      const message = String(error?.message || error);
      errors.push(endpoint.label + ": " + message);
      rpcDiagnostics.errors.push(endpoint.label + ": " + message);
    }
  }
  throw new Error("Solana RPC providers failed — " + errors.join(" | "));
}

async function rpcBatch(calls, env) {
  const resolved = getRpcEndpoints(env);
  const errors = [...resolved.errors];

  // Some RPC gateways reject JSON-RPC batch payloads even though they support
  // each underlying method. Retry that provider with bounded parallel singles
  // before abandoning it; this is especially important for free/shared RPCs.
  async function requestSingle(endpoint, call, id) {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: call.method, params: call.params }),
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) {
      const retryAfter = response.headers.get("Retry-After");
      throw new Error("HTTP " + response.status + (retryAfter ? " (Retry-After " + retryAfter + "s)" : ""));
    }
    return parseRpcSingleResponse(await response.json(), id);
  }

  for (const endpoint of resolved.endpoints) {
    try {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(calls.map((call, index) => ({
          jsonrpc: "2.0", id: index + 1, method: call.method, params: call.params
        }))),
        signal: AbortSignal.timeout(7000)
      });
      if (!response.ok) {
        const retryAfter = response.headers.get("Retry-After");
        const statusError = new Error("HTTP " + response.status + (retryAfter ? " (Retry-After " + retryAfter + "s)" : ""));
        statusError.batchUnsupported = [400, 405, 415, 501].includes(response.status);
        throw statusError;
      }
      const data = await response.json();
      if (!Array.isArray(data)) {
        if (calls.length < 2) throw new Error("RPC batch response invalid");
        const results = await Promise.all(calls.map((call, index) => requestSingle(endpoint, call, index + 1)));
        rpcDiagnostics.successes.push(endpoint.label + " (single-request fallback)");
        return results;
      }
      const results = parseRpcBatchResponse(data, calls.length);
      rpcDiagnostics.successes.push(endpoint.label);
      return results;
    } catch (error) {
      const message = String(error?.message || error);
      if (error?.batchUnsupported && calls.length > 1) {
        try {
          const results = await Promise.all(calls.map((call, index) => requestSingle(endpoint, call, index + 1)));
          rpcDiagnostics.successes.push(endpoint.label + " (single-request fallback)");
          return results;
        } catch (fallbackError) {
          const fallbackMessage = String(fallbackError?.message || fallbackError);
          errors.push(endpoint.label + " batch unsupported; single requests failed: " + fallbackMessage);
          rpcDiagnostics.errors.push(endpoint.label + " batch unsupported; single requests failed: " + fallbackMessage);
          continue;
        }
      }
      errors.push(endpoint.label + ": " + message);
      rpcDiagnostics.errors.push(endpoint.label + ": " + message);
    }
  }
  throw new Error("Solana RPC batch providers failed — " + errors.join(" | "));
}

async function getJson(url) {
  const host = new URL(url).hostname;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(12000) });
    } catch (error) {
      lastError = new Error(host + " network error: " + String(error?.message || error));
      if (attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      throw lastError;
    }
    if (response.ok) return response.json();
    const status = response.status;
    lastError = new Error(host + " HTTP " + status);
    if (status !== 429 && status < 500) throw lastError;
    if (attempt < 2) {
      const retryHeader = response.headers.get("Retry-After");
      let retryAfterMs = 0;
      if (retryHeader) {
        const seconds = Number(retryHeader);
        retryAfterMs = Number.isFinite(seconds) && seconds > 0
          ? seconds * 1000
          : Math.max(0, Date.parse(retryHeader) - Date.now());
      }
      // Respect long provider cooldowns instead of retrying early and extending the rate limit.
      if (status === 429 && retryAfterMs > 10000) {
        throw new Error(host + " HTTP 429 (provider asks to retry after " + Math.ceil(retryAfterMs / 1000) + "s)");
      }
      const delay = retryAfterMs > 0 ? retryAfterMs : 1500 * (attempt + 1);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastError || new Error(host + " request failed");
}

async function getDexJson(url, env, ttlSeconds = 30) {
  // Cache responses and enforce a shared cooldown after HTTP 429.
  // Stale cached discovery profiles are allowed during cooldown, but stale
  // market data is never used for safety checks or simulated purchases.
  let cacheKey, cached = null;
  const discoveryOnly = url.includes("/token-profiles/latest/v1");
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
    const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    cacheKey = "dex_cache:" + hash;
    cached = await env.BOT_STATE.get(cacheKey, "json");
    if (cached?.savedAt && Date.now() - cached.savedAt < ttlSeconds * 1000) {
      return cached.data;
    }
  } catch (error) {
    console.warn("DexScreener cache read warning", String(error?.message || error));
  }

  try {
    const cooldown = await env.BOT_STATE.get("dex_cooldown", "json");
    if (cooldown?.until > Date.now()) {
      if (discoveryOnly && cached?.data) return cached.data;
      throw new Error("DexScreener cooldown active; retry in " +
        Math.ceil((cooldown.until - Date.now()) / 1000) + "s");
    }
  } catch (error) {
    if (String(error?.message || error).includes("cooldown active")) throw error;
    console.warn("DexScreener cooldown read warning", String(error?.message || error));
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (response.status === 429) {
    const retryHeader = response.headers.get("Retry-After");
    const seconds = Number(retryHeader);
    const retryAfterMs = Number.isFinite(seconds) && seconds > 0
      ? seconds * 1000
      : Math.max(0, Date.parse(retryHeader || "") - Date.now());
    const cooldownMs = Math.min(15 * 60 * 1000, Math.max(60 * 1000, retryAfterMs));
    try {
      await env.BOT_STATE.put("dex_cooldown", JSON.stringify({ until: Date.now() + cooldownMs }), {
        expirationTtl: Math.ceil(cooldownMs / 1000) + 30
      });
    } catch (error) {
      console.warn("DexScreener cooldown write warning", String(error?.message || error));
    }
    if (discoveryOnly && cached?.data) return cached.data;
    throw new Error("api.dexscreener.com HTTP 429; cooldown " + Math.ceil(cooldownMs / 1000) + "s");
  }
  if (!response.ok) throw new Error("api.dexscreener.com HTTP " + response.status);
  const data = await response.json();
  if (cacheKey) {
    try {
      await env.BOT_STATE.put(cacheKey, JSON.stringify({ savedAt: Date.now(), data }), {
        expirationTtl: Math.max(60, ttlSeconds * 2)
      });
    } catch (error) {
      console.warn("DexScreener cache write warning", String(error?.message || error));
    }
  }
  return data;
}

export function mintDetails(account) {
  const value = account?.value;
  if (!value) throw new Error("Mint account unavailable");
  let mintAuthority = null, freezeAuthority = null, extensions = [], decimals = null;
  let extensionsMalformed = false, transferFeeConfig = null;
  const parsed = value.data?.parsed?.info;
  if (parsed) {
    mintAuthority = !!parsed.mintAuthority;
    freezeAuthority = !!parsed.freezeAuthority;
    if (Number.isInteger(parsed.decimals)) decimals = parsed.decimals;
    // Parsed JSON does not carry the raw Token-2022 TLV bytes needed to
    // independently inspect transfer-fee extensions. Do not treat an omitted
    // parsed extension list as proof that no transfer fee is configured.
    if (value.owner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") {
      extensionsMalformed = true;
    }
  }
  const raw = value.data;
  if (Array.isArray(raw) && typeof raw[0] === "string") {
    let bytes;
    try {
      bytes = Uint8Array.from(atob(raw[0]), character => character.charCodeAt(0));
    } catch {
      bytes = null;
      extensionsMalformed = true;
    }
    if (bytes && bytes.length >= 82) {
      decimals = bytes[44];
      const u32 = index => (bytes[index] | (bytes[index + 1] << 8) |
        (bytes[index + 2] << 16) | (bytes[index + 3] << 24)) >>> 0;
      const mintAuthorityOption = u32(0), freezeAuthorityOption = u32(46);
      if (mintAuthorityOption <= 1 && freezeAuthorityOption <= 1 && bytes[45] === 1) {
        mintAuthority = mintAuthorityOption === 1;
        freezeAuthority = freezeAuthorityOption === 1;
      } else {
        extensionsMalformed = true;
      }
      if (bytes.length > 82) {
        if (bytes.length < 166 || bytes[165] !== 1) {
          extensionsMalformed = true;
        } else {
          const readU16 = index => bytes[index] | (bytes[index + 1] << 8);
          const readU64 = index => {
            let result = 0n;
            for (let i = 7; i >= 0; i--) result = (result << 8n) | BigInt(bytes[index + i]);
            return result;
          };
          const seen = new Set();
          let offset = 166;
          while (offset < bytes.length) {
            if (offset + 4 > bytes.length) {
              extensionsMalformed = true;
              break;
            }
            const type = readU16(offset), length = readU16(offset + 2);
            if (type === 0 && length === 0) {
              if (bytes.subarray(offset).some(byte => byte !== 0)) extensionsMalformed = true;
              break;
            }
            if (type === 0 || length === 0 || seen.has(type) || offset + 4 + length > bytes.length) {
              extensionsMalformed = true;
              break;
            }
            seen.add(type);
            extensions.push(type);
            const dataOffset = offset + 4;
            if (type === 1) {
              if (length !== 108) {
                extensionsMalformed = true;
                break;
              }
              const older = {
                epoch: readU64(dataOffset + 72).toString(),
                maximumFeeAtomic: readU64(dataOffset + 80).toString(),
                basisPoints: readU16(dataOffset + 88)
              };
              const newer = {
                epoch: readU64(dataOffset + 90).toString(),
                maximumFeeAtomic: readU64(dataOffset + 98).toString(),
                basisPoints: readU16(dataOffset + 106)
              };
              if (older.basisPoints > 10000 || newer.basisPoints > 10000) {
                extensionsMalformed = true;
                break;
              }
              const withheldAmountAtomic = readU64(dataOffset + 64).toString();
              transferFeeConfig = {
                configAuthorityPresent: bytes.subarray(dataOffset, dataOffset + 32).some(byte => byte !== 0),
                withdrawAuthorityPresent: bytes.subarray(dataOffset + 32, dataOffset + 64).some(byte => byte !== 0),
                withheldAmountAtomic,
                older,
                newer,
                hasConfiguredFee: BigInt(older.maximumFeeAtomic) > 0n ||
                  BigInt(newer.maximumFeeAtomic) > 0n || older.basisPoints > 0 ||
                  newer.basisPoints > 0 || BigInt(withheldAmountAtomic) > 0n
              };
            }
            offset += 4 + length;
          }
        }
      }
    } else if (bytes) {
      extensionsMalformed = true;
    }
  } else if (!parsed) {
    extensionsMalformed = true;
  }
  return {
    mintAuthority, freezeAuthority, extensions, extensionsMalformed,
    transferFeeConfig, decimals, owner: value.owner
  };
}
// The endpoint and pinned Ed25519 public key are deployment configuration,
// not secrets. Missing or invalid configuration keeps Paper Buy fail-closed.
async function checkTrustedTime(env) {
  // V2 is the only accepted Worker path. Missing gateway URL, key ID, or
  // independently pinned gateway key fails closed; there is no V1 downgrade.
  const attestation = await fetchTrustedTimeV2Attestation({
    url: env.TRUSTED_TIME_V2_URL,
    expectedKeyId: env.TRUSTED_TIME_V2_KEY_ID,
    pinnedPublicKeyBase64: env.TRUSTED_TIME_V2_PUBLIC_KEY
  });
  if (!attestation.ok) return attestation;
  try {
    const authority = await coordinatorRequest(env, "trusted-time/v2/advance", {
      keyId: attestation.keyId,
      nonce: attestation.nonce,
      timestampMs: attestation.timestampMs,
      uncertaintyMs: attestation.uncertaintyMs,
      sourceOperatorIds: attestation.sourceOperatorIds,
      signature: attestation.signature
    });
    if (authority?.ok !== true) {
      return { ok: false, reason: "Durable trusted-time V2 interval authority did not confirm persistence" };
    }
    return { ...attestation, authorityVerified: true };
  } catch {
    return {
      ok: false,
      reason: "Durable trusted-time V2 interval authority rejected or could not persist the attestation"
    };
  }
}

async function checkPriceAgreement(mint, env) {
  // Anchor the request window to trusted time, then use monotonic elapsed time;
  // never compare trusted timestamps against the host wall clock.
  const trustedStartRequestStartedAt = performance.now();
  const trustedStart = await checkTrustedTime(env);
  const trustedStartElapsedMs = performance.now() - trustedStartRequestStartedAt;
  if (!trustedStart.ok) return trustedStart;
  if (!Number.isFinite(trustedStartElapsedMs) || trustedStartElapsedMs < 0) {
    throw new Error("Monotonic trusted-time request duration is invalid");
  }
  const quoteRequestStartedAt = performance.now();
  // Always fetch both observations directly; do not use the cached DexScreener
  // market snapshot for this safety gate.
  const [quote, dexResponse] = await Promise.all([
    fetchJupiterQuote({
      inputMint: SOLANA_USDC_MINT,
      outputMint: mint,
      amountAtomic: PAPER_BUY_USDC_ATOMIC,
      apiKey: env.JUPITER_API_KEY
    }),
    fetch("https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
      redirect: "error"
    })
  ]);
  const quoteRequestElapsedMs = performance.now() - quoteRequestStartedAt;
  if (!Number.isFinite(quoteRequestElapsedMs) || quoteRequestElapsedMs < 0) {
    throw new Error("Monotonic quote request duration is invalid");
  }
  if (!dexResponse?.ok) throw new Error("Fresh DexScreener price unavailable");
  const dexData = await dexResponse.json();
  const market = (dexData?.pairs || [])
    .filter(pair => pair.chainId === "solana" && pair.baseToken?.address === mint)
    .sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
  const dexPriceUsd = Number(market?.priceUsd || 0);
  if (!(dexPriceUsd > 0) || !Number.isFinite(dexPriceUsd)) {
    throw new Error("Fresh DexScreener price is invalid");
  }
  if (!Number.isSafeInteger(quote.fetchedAt) ||
      quote.inputMint !== SOLANA_USDC_MINT || quote.outputMint !== mint ||
      quote.inputAmountAtomic !== PAPER_BUY_USDC_ATOMIC ||
      quote.evidenceClass !== "provider-response-unverified") {
    throw new Error("Jupiter quote is stale or does not match the requested Paper Buy");
  }
  const [mintAccount] = await rpcBatch([
    { method: "getAccountInfo", params: [mint, { encoding: "base64", commitment: "confirmed" }] }
  ], env);
  const decimals = mintDetails(mintAccount).decimals;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error("Mint decimals unavailable; price agreement cannot be verified");
  }
  const jupiterPriceUsd = atomicUnitRatioToNumber({
    numeratorAtomic: PAPER_BUY_USDC_ATOMIC,
    numeratorDecimals: 6, // USDC has six decimal places.
    denominatorAtomic: quote.outputAmountAtomic,
    denominatorDecimals: decimals
  });
  const comparison = comparePaperPrices({ dexPriceUsd, jupiterPriceUsd });
  if (!comparison.ok) {
    return { ok: false, reason: "Jupiter/DexScreener price deviation exceeds the 1% Paper Buy limit",
      deviationPct: comparison.deviationPct };
  }
  return { ok: true, deviationPct: comparison.deviationPct,
    dexPriceUsd, jupiterPriceUsd,
    quoteWindow: {
      startTimestampMs: trustedStart.timestampMs,
      startUncertaintyMs: trustedStart.uncertaintyMs,
      // Include the trusted-time gateway round trip before quote retrieval.
      elapsedMs: Math.ceil(trustedStartElapsedMs + quoteRequestElapsedMs)
    },
    evidenceClass: "provider-response-unverified" };
}

async function inspectMint(mint, env) {
  // Check for a real Solana market first. New-token profile entries can exist
  // before DexScreener has indexed a tradable pair; avoid spending RPC calls then.
  const dex = await getDexJson(
    "https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), env, 90
  );
  const market = (dex.pairs || []).filter(p => p.chainId === "solana")
    .sort((a,b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
  if (!market) throw new Error("No Solana market pair");

  const [rug, rpcResults] = await Promise.all([
    getJson("https://api.rugcheck.xyz/v1/tokens/" + encodeURIComponent(mint) + "/report"),
    rpcBatch([
      { method: "getAccountInfo", params: [mint, { encoding: "base64", commitment: "confirmed" }] },
      { method: "getProgramAccounts", params: ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", { commitment: "finalized", withContext: true, filters: [{ memcmp: { offset: 0, bytes: mint } }], dataSlice: { offset: 32, length: 40 } }] },
      { method: "getProgramAccounts", params: ["TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", { commitment: "finalized", withContext: true, filters: [{ memcmp: { offset: 0, bytes: mint } }], dataSlice: { offset: 32, length: 40 } }] },
      { method: "getTokenSupply", params: [mint, { commitment: "finalized" }] }
    ], env)
  ]);
  const [account, splAccounts, token2022Accounts, supply] = rpcResults;
  const details = mintDetails(account);
  const enumeration = buildCompleteHolderEnumeration({
    mint,
    splResult: splAccounts,
    token2022Result: token2022Accounts,
    supplyResult: supply
  });
  const concentration = calculateCompleteHolderConcentration({
    mint,
    supplyAtomic: enumeration.supplyAtomic,
    largestAccounts: enumeration.largestAccounts,
    accountDetails: enumeration.accountDetails
  });
  const largestPct = concentration.largestOwnerPpm / 10000;
  const topTenPct = concentration.topTenOwnersPpm / 10000;
  const liquidity = Number(market.liquidity?.usd || 0);
  const volume = Number(market.volume?.h24 || 0);
  const sells = Number(market.txns?.h24?.sells || 0);
  const reasons = [];
  if (liquidity < 10000) reasons.push("Liquidity below $10,000");
  if (volume < 1000) reasons.push("24h volume below $1,000");
  if (sells <= 0) reasons.push("No 24h sells");
  if (details.mintAuthority !== false || details.freezeAuthority !== false) reasons.push("Mint/Freeze authority not confirmed inactive");
  if (!["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"].includes(details.owner)) {
    reasons.push("Mint account owner is not a recognized SPL token program");
  }
  if (details.extensionsMalformed) reasons.push("Token-2022 mint extension data is malformed or incomplete");
  if (details.transferFeeConfig &&
      (details.transferFeeConfig.configAuthorityPresent || details.transferFeeConfig.hasConfiguredFee)) {
    reasons.push("Token-2022 transfer-fee configuration requires manual fee review");
  }
  if (concentration.largestOwnerAbove30Percent) reasons.push("Largest holder above 30%");
  if (concentration.topTenOwnersAbove50Percent) reasons.push("Top 10 holders above 50%");
  const rugScore = Number(rug?.score);
  if (!isAcceptableRugCheckScore(rug?.score)) {
    reasons.push("RugCheck unavailable or score invalid/above 2500");
  }
  if (details.extensions.some(type => RISKY_EXTENSIONS.has(type))) reasons.push("Risky Token-2022 extension detected");
  const price = Number(market.priceUsd || 0);
  if (!(price > 0)) reasons.push("Price unavailable");
  return { ok: reasons.length === 0, reasons, price, market, rugScore: rug?.score, largestPct, topTenPct };
}
async function refreshTrades(state, env) {
  const open = state.trades.filter(t => !t.sold);
  if (!open.length) return 0;
  const addresses = [...new Set(open.map(t => t.mint).filter(Boolean))].slice(0, 30);
  const data = await getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + addresses.map(encodeURIComponent).join(","), env, 15);
  const best = new Map();
  for (const pair of (data.pairs || []).filter(p => p.chainId === "solana")) {
    const mint = pair.baseToken?.address;
    if (!mint) continue;
    if (!best.has(mint) || Number(pair.liquidity?.usd || 0) > Number(best.get(mint).liquidity?.usd || 0)) best.set(mint, pair);
  }
  let sold = 0;
  for (const trade of open) {
    const price = Number(best.get(trade.mint)?.priceUsd || 0);
    if (!(price > 0)) continue;
    trade.currentPrice = price;
    if (price >= Number(trade.buyPrice) * 1.10 || price <= Number(trade.buyPrice) * 0.95) {
      const saleValue = Number((Number(trade.tokens) * price).toFixed(2));
      state.balance = Number((state.balance + saleValue).toFixed(2));
      Object.assign(trade, { sold: true, sellPrice: price, saleValue, soldAt: new Date().toISOString() });
      sold++;
    }
  }
  return sold;
}
async function autoBuy(state, env) {
  if (!state.autoEnabled || state.paused || state.balance < 5 || state.trades.filter(t => !t.sold).length >= 10) return "Auto-buy inactive, paused, or limit reached.";
  const profiles = await getDexJson("https://api.dexscreener.com/token-profiles/latest/v1", env, 15);
  const seen = new Set();
  const tokens = Array.isArray(profiles) ? profiles.filter(t => {
    const mint = String(t?.tokenAddress || "");
    if (t?.chainId !== "solana" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || seen.has(mint)) return false;
    seen.add(mint);
    return true;
  }) : [];
  let checked = 0, bought = 0, skippedExisting = 0;
  const report = [];
  const scanned = new Set(state.scannedMints);
  const traded = new Set(state.trades.map(t => t.mint));
  for (const token of tokens) {
    if (checked >= 10 || state.balance < 5 || state.trades.filter(t => !t.sold).length >= 10) break;
    const mint = token.tokenAddress;
    if (scanned.has(mint) || traded.has(mint)) { skippedExisting++; continue; }
    const deferred = state.deferredMints.find(item => item.mint === mint);
    if (deferred && Number(deferred.retryAt) > Date.now()) continue;
    state.deferredMints = state.deferredMints.filter(item => item.mint !== mint);
    checked++;
    try {
      const result = await inspectMint(mint, env);
      // Only mark a mint as scanned after a complete inspection.
      // Temporary RPC/API failures remain eligible for a later retry.
      state.scannedMints.push(mint);
      if (!result.ok) {
        report.push({ mint, status: "rejected", reasons: result.reasons });
        continue;
      }
      state.balance = Number((state.balance - 5).toFixed(2));
      state.trades.push({
        mint, amount: 5, buyPrice: result.price, currentPrice: result.price,
        tokens: 5 / result.price, sold: false, boughtAt: new Date().toISOString(),
        mode: "paper", riskChecks: "passed"
      });
      bought++;
      report.push({ mint, status: "bought-paper", reasons: ["هەموو پشکنینەکان تێپەڕاند"] });
    } catch (error) {
      const message = String(error?.message || "داتای پشکنین بەردەست نییە");
      if (message === "No Solana market pair") {
        // Keep the token eligible, but don't let an unindexed profile consume
        // every minute's scan slot. Recheck it after a short cooldown.
        state.deferredMints.push({ mint, retryAt: Date.now() + 5 * 60 * 1000 });
        report.push({ mint, status: "deferred", reasons: ["بازاڕی Solana هێشتا نەدۆزراوەتەوە؛ دوای ٥ خولەک دووبارە پشکنین دەکرێت"] });
      } else {
        report.push({ mint, status: "blocked-error", reasons: [message] });
      }
      // Unknown or unavailable data always means no simulated purchase.
    }
  }
  state.scannedMints = state.scannedMints.slice(-1000);
  state.deferredMints = state.deferredMints.slice(-1000);
  state.lastScanReport = report.slice(-20);
  const blocked = report.filter(x => x.status === "rejected" || x.status === "blocked-error").length;
  const deferred = report.filter(x => x.status === "deferred").length;
  const noNewTokens = checked === 0
    ? " No unscanned new Solana tokens were available in the latest profile list; " + skippedExisting + " already-seen tokens skipped."
    : "";
  return "Checked " + checked + " new tokens (max 10 per cycle); paper buys: " + bought + ". " + blocked + " blocked; " + deferred + " waiting for a Solana market; reasons saved in scan report." + noNewTokens;
}


function base32Encode(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0; const out = [];
  for (const char of String(input || "").toUpperCase().replace(/=|\s/g, "")) {
    const n = alphabet.indexOf(char);
    if (n < 0) throw new Error("Invalid authenticator secret");
    value = (value << 5) | n; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
async function totpCode(secret, time = Date.now()) {
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = Math.floor(time / 30000);
  const msg = new Uint8Array(8);
  let n = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = n & 255; n = Math.floor(n / 256); }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = mac[mac.length - 1] & 15;
  const binary = ((mac[offset] & 127) << 24) | ((mac[offset + 1] & 255) << 16) | ((mac[offset + 2] & 255) << 8) | (mac[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, "0");
}
async function verifyTotp(secret, code) {
  if (!/^\d{6}$/.test(String(code || ""))) return false;
  for (const drift of [-30000, 0, 30000]) {
    if (await totpCode(secret, Date.now() + drift) === String(code)) return true;
  }
  return false;
}
async function hashText(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function readProfile(env) {
  return await env.BOT_STATE.get("admin_profile", "json") || {
    email: "", phone: "", emailVerified: false, phoneVerified: false,
    totpEnabled: false, totpSecret: null, backupHash: null
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const buildId = env.BUILD_ID || env.CF_VERSION_METADATA?.id || "local-unversioned";
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, mode: "paper-trading", scheduler: "Cloudflare Cron", storage: "Durable Object (paper state) + Workers KV (sessions/cache)", build: buildId });
    }
    if (url.pathname === "/version" && request.method === "GET") {
      return json({ ok: true, build: buildId, frontend: "premium-dashboard-v2", asset: "index.html" });
    }
    if (url.pathname === "/asset-check" && request.method === "GET") {
      try {
        const assetUrl = new URL("/index.html", request.url);
        const asset = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
        const html = await asset.clone().text();
        return json({ ok: asset.ok, status: asset.status, contentType: asset.headers.get("Content-Type"), bytes: new TextEncoder().encode(html).length, hasDashboardTitle: html.includes("پشکنەری زیرەکی کۆینی سولانا"), hasPremiumDesign: html.includes('id="SB_FINAL_PURPLE_GLASS"') && html.includes("SOLANA SMART BOT"), hasFinalPurpleGlass: html.includes('id="SB_FINAL_PURPLE_GLASS"'), hasOldClaudeSkin: html.includes("SB_CLAUDE_SKIN"), hasLegacyPremiumSection: html.includes("FINAL PREMIUM DASHBOARD V2"), styleTags: [...html.matchAll(/<style\b[^>]*>/gi)].map(match => match[0]), hasLoginPanel: html.includes("serverLogin") });
      } catch (error) {
        return json({ ok: false, error: String(error?.message || error) }, 500);
      }
    }
    if (url.pathname === "/dashboard-test" && request.method === "GET" && env.ENABLE_DIAGNOSTIC_ROUTES === "true") {
      const assetUrl = new URL("/index.html", request.url);
      const asset = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
      if (!asset.ok) return new Response("Dashboard asset unavailable", { status: 502 });
      let html = await asset.text();
      const probe = `<div id="sb-page-probe" style="position:fixed;z-index:2147483647;left:8px;right:8px;bottom:8px;padding:12px;border:2px solid #27e7d3;border-radius:12px;background:#07152b;color:#fff;font:12px/1.45 system-ui;direction:ltr;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere">DASHBOARD TEST: checking visible elements…</div><script>(function(){var p=document.getElementById("sb-page-probe");function update(extra){try{var m=document.querySelector("main"),h=document.querySelector("header"),l=document.getElementById("serverLogin"),c=l&&l.querySelector(".login-card"),b=document.body;var cs=function(x){if(!x)return "missing";var s=getComputedStyle(x),r=x.getBoundingClientRect();return "display="+s.display+", visibility="+s.visibility+", opacity="+s.opacity+", rect="+Math.round(r.width)+"x"+Math.round(r.height)+", text="+(x.innerText||"").trim().slice(0,70)};var s=getComputedStyle(b);p.textContent="DASHBOARD TEST: HTML loaded\\nBody: "+s.backgroundColor+" / "+s.color+" / "+s.display+"\\nMain: "+cs(m)+"\\nHeader: "+cs(h)+"\\nLogin: "+cs(l)+"\\nLogin card: "+cs(c)+"\\nBody text length: "+(b.innerText||"").length+"\\n"+(extra||"Page scripts had time to run.");}catch(e){p.textContent="PROBE ERROR: "+e.message;}}window.addEventListener("error",function(e){update("JAVASCRIPT ERROR: "+e.message+" @ "+e.lineno+":"+e.colno);});window.addEventListener("unhandledrejection",function(e){update("PROMISE ERROR: "+String(e.reason&&e.reason.message||e.reason));});setTimeout(function(){update();},1800);})();</script>`;
      html = html.replace(/<body[^>]*>/i, match => match + probe);
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" }
      });
    }
    if (url.pathname === "/screen-test" && request.method === "GET" && env.ENABLE_DIAGNOSTIC_ROUTES === "true") {
      return new Response("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Screen Test</title><style>html,body{margin:0;min-height:100%;background:#10152b;color:#fff;font:18px system-ui}main{margin:24px auto;padding:24px;max-width:520px;border:2px solid #27e7d3;border-radius:18px;background:linear-gradient(135deg,#24104d,#063b43);text-align:center}h1{color:#27e7d3}p{line-height:1.6}</style></head><body><main><h1>SCREEN TEST OK</h1><p>If you can read this, your browser can display a page from this Worker.</p><p>HTTP route: /screen-test</p></main></body></html>", {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    if (url.pathname === "/api/login" && request.method === "POST") {
      try {
        const { password } = await request.json();
        const expected = env.BOT_LOGIN_PASSWORD;
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        const ipHash = await hashText(ip);
        const legacyFailures = await env.BOT_STATE.get("login_fail:" + ip, "json") || { count: 0 };
        const loginLimit = await authRateLimitRequest(env, "/login-attempt", {
          ipHash,
          legacyCount: Number(legacyFailures.count || 0)
        });
        if (!loginLimit.allowed) {
          return json({ error: "زۆر هەوڵی چوونەژوورەوە دراوە؛ ١٥ خولەک چاوەڕێ بکە." }, 429);
        }
        if (!expected || typeof password !== "string" || password !== expected) {
          return json({ error: "وشەی نهێنی هەڵەیە" }, 401);
        }
        await authRateLimitRequest(env, "/login-clear", { ipHash });
        await env.BOT_STATE.delete("login_fail:" + ip);
        const profile = await readProfile(env);
        // A damaged MFA profile must never downgrade to password-only login.
        if (profile.totpEnabled && (typeof profile.totpSecret !== "string" || !profile.totpSecret.trim())) {
          return json({ error: "Authenticator configuration is incomplete; administrator recovery is required." }, 503);
        }
        if (profile.totpEnabled) {
          const challengeId = crypto.randomUUID();
          await env.BOT_STATE.put("mfa_challenge:" + challengeId, JSON.stringify({ createdAt: Date.now(), attempts: 0 }), { expirationTtl: 300 });
          return json({ ok: true, mfaRequired: true, challengeId });
        }
        const token = crypto.randomUUID();
        const expiresAt = Date.now() + SESSION_MS;
        await env.BOT_STATE.put("session:" + token, JSON.stringify({ expiresAt, authVersion: Number(profile.authVersion || 0) }), { expirationTtl: Math.ceil(SESSION_MS / 1000) });
        return json({ ok: true, token });
      } catch (error) {
        if (error?.status === 503) return json({ error: "خزمەتگوزاری پاراستنی چوونەژوورەوە بەردەست نییە؛ دواتر هەوڵ بدە." }, 503);
        return json({ error: "داواکاری هەڵەیە" }, 400);
      }
    }
    if (url.pathname === "/api/login/totp" && request.method === "POST") {
      try {
        const { challengeId, code } = await request.json();
        if (typeof challengeId !== "string" || typeof code !== "string") return json({ error: "کۆدی پشتڕاستکردنەوە نادروستە" }, 400);
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        const ipHash = await hashText(ip);
        const ipFailureKey = "totp_fail:" + ip;
        const key = "mfa_challenge:" + challengeId;
        const challenge = await env.BOT_STATE.get(key, "json");
        if (!challenge || Date.now() - Number(challenge.createdAt || 0) > 300000) return json({ error: "کاتی چوونەژوورەوە تەواو بوو؛ دووبارە هەوڵ بدە" }, 401);
        if (Number(challenge.attempts || 0) >= 5) { await env.BOT_STATE.delete(key); return json({ error: "هەوڵەکان تەواو بوون؛ دووبارە بچۆ ژوورەوە" }, 429); }
        const legacyIpFailures = await env.BOT_STATE.get(ipFailureKey, "json") || { count: 0 };
        const mfaLimit = await authRateLimitRequest(env, "/mfa-attempt", {
          ipHash,
          challengeId,
          legacyIpCount: Number(legacyIpFailures.count || 0),
          legacyChallengeCount: Number(challenge.attempts || 0)
        });
        if (!mfaLimit.allowed) {
          if (mfaLimit.reason === "challenge") {
            await env.BOT_STATE.delete(key);
            return json({ error: "هەوڵەکان تەواو بوون؛ دووبارە بچۆ ژوورەوە" }, 429);
          }
          return json({ error: "هەوڵەکانی Authenticator زۆر بوون؛ ١٥ خولەک چاوەڕێ بکە." }, 429);
        }
        const profile = await readProfile(env);
        if (!profile.totpEnabled || typeof profile.totpSecret !== "string" || !profile.totpSecret.trim()) {
          return json({ error: "Authenticator is not configured correctly" }, 401);
        }
        let valid = await verifyTotp(profile.totpSecret, code);
        let credentialClaimHash = null;
        let backupCodeUsed = false;
        if (valid) {
          // A TOTP value is claimable only once during its short validity window,
          // including across separate login challenges.
          credentialClaimHash = await hashText("totp:" + profile.totpSecret + ":" + code);
        } else if (profile.backupHash) {
          const submittedHash = await hashText(String(code).trim().toUpperCase());
          if (submittedHash === profile.backupHash) {
            valid = true;
            backupCodeUsed = true;
            credentialClaimHash = await hashText("backup:" + profile.backupHash);
          }
        }
        if (!valid) {
          return json({ error: "کۆدی Authenticator هەڵەیە" }, 401);
        }
        const credentialClaim = await authRateLimitRequest(env, "/mfa-credential-claim", { credentialHash: credentialClaimHash });
        if (!credentialClaim.claimed) {
          return json({ error: "ئەم کۆدە پێشتر بەکارهاتووە؛ کۆدێکی نوێ بەکاربهێنە." }, 409);
        }
        const challengeClaim = await authRateLimitRequest(env, "/mfa-challenge-claim", { challengeId });
        if (!challengeClaim.claimed) {
          try { await authRateLimitRequest(env, "/mfa-credential-release", { credentialHash: credentialClaimHash }); } catch {}
          return json({ error: "ئەم داواکارییەی پشتڕاستکردنەوە پێشتر بەکارهاتووە؛ دووبارە بچۆ ژوورەوە." }, 409);
        }
        try {
          if (backupCodeUsed) {
            // The atomic credential claim prevents concurrent reuse while this
            // one-time backup hash is removed from the profile.
            profile.backupHash = null;
            await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          }
          await authRateLimitRequest(env, "/mfa-clear", { ipHash, challengeId });
          await env.BOT_STATE.delete(ipFailureKey);
          await env.BOT_STATE.delete(key);
          const token = crypto.randomUUID();
          const expiresAt = Date.now() + SESSION_MS;
          await env.BOT_STATE.put("session:" + token, JSON.stringify({ expiresAt, authVersion: Number(profile.authVersion || 0), mfaVerified: true, mfaVerifiedAt: Date.now() }), { expirationTtl: Math.ceil(SESSION_MS / 1000) });
          return json({ ok: true, token });
        } catch (error) {
          try { await authRateLimitRequest(env, "/mfa-credential-release", { credentialHash: credentialClaimHash }); } catch {}
          try { await authRateLimitRequest(env, "/mfa-challenge-release", { challengeId }); } catch {}
          throw error;
        }
      } catch (error) {
        if (error?.status === 503) return json({ error: "خزمەتگوزاری پاراستنی MFA بەردەست نییە؛ دواتر هەوڵ بدە." }, 503);
        return json({ error: "نەتوانرا کۆدی پشتڕاستکردنەوە بپشکنرێت" }, 400);
      }
    }
    if (url.pathname.startsWith("/api/")) {
      if (!(await authorized(request, env))) return json({ error: "Unauthorized" }, 401);
      if (url.pathname === "/api/logout" && request.method === "POST") {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        if (token) await env.BOT_STATE.delete("session:" + token);
        return json({ ok: true });
      }
      if (url.pathname === "/api/profile" && request.method === "GET") {
        const p = await readProfile(env);
        return json({ email: p.email || "", phone: p.phone || "", emailVerified: !!p.emailVerified, phoneVerified: !!p.phoneVerified, totpEnabled: !!p.totpEnabled });
      }
      if (url.pathname === "/api/profile" && request.method === "PUT") {
        try {
          const body = await request.json();
          const p = await readProfile(env);
          if (typeof body.email === "string") {
            const email = body.email.trim().slice(0, 254);
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "ئیمەیڵەکە دروست نییە" }, 400);
            if (email !== p.email) p.emailVerified = false;
            p.email = email;
          }
          if (typeof body.phone === "string") {
            const phone = body.phone.trim().slice(0, 24);
            if (phone && !/^\+?[0-9\s()-]{7,20}$/.test(phone)) return json({ error: "ژمارەی مۆبایل دروست نییە" }, 400);
            if (phone !== p.phone) p.phoneVerified = false;
            p.phone = phone;
          }
          await env.BOT_STATE.put("admin_profile", JSON.stringify(p));
          return json({ ok: true, email: p.email, phone: p.phone, emailVerified: !!p.emailVerified, phoneVerified: !!p.phoneVerified, totpEnabled: !!p.totpEnabled, message: "زانیاری پڕۆفایل پاشەکەوت کرا؛ ئیمەیڵ و مۆبایل هێشتا پشتڕاست نەکراونەتەوە." });
        } catch { return json({ error: "زانیاری پڕۆفایل نادروستە" }, 400); }
      }
      if (url.pathname === "/api/totp/setup" && request.method === "POST") {
        const p = await readProfile(env);
        if (p.totpEnabled) return json({ error: "Google Authenticator پێشتر چالاک کراوە" }, 409);
        const secretBytes = crypto.getRandomValues(new Uint8Array(20));
        const secret = base32Encode(secretBytes);
        p.pendingTotpSecret = secret;
        p.pendingTotpAt = Date.now();
        await env.BOT_STATE.put("admin_profile", JSON.stringify(p));
        const label = encodeURIComponent("Solana Smart Bot Admin");
        const issuer = encodeURIComponent("Solana Smart Bot");
        const uri = "otpauth://totp/" + label + "?secret=" + secret + "&issuer=" + issuer + "&algorithm=SHA1&digits=6&period=30";
        return json({ ok: true, secret, otpauthUri: uri, message: "ئەم کلیلە لە Google Authenticator بە شێوەی دستی زیاد بکە؛ پاشان کۆدی ٦ ژمارەیی بنووسە." });
      }
      if (url.pathname === "/api/totp/confirm" && request.method === "POST") {
        let claimedSecretHash = null;
        try {
          const { code } = await request.json();
          const p = await readProfile(env);
          if (!p.pendingTotpSecret || Date.now() - Number(p.pendingTotpAt || 0) > 600000) return json({ error: "کلیلی کاتی بەسەرچووە؛ setup دووبارە بکە" }, 400);
          const ip = request.headers.get("CF-Connecting-IP") || "unknown";
          const ipHash = await hashText(ip);
          const setupLimit = await authRateLimitRequest(env, "/totp-setup-attempt", { ipHash });
          if (!setupLimit.allowed) return json({ error: "هەوڵی چالاککردنی Authenticator زۆر بوو؛ ١٥ خولەک چاوەڕێ بکە." }, 429);
          if (!(await verifyTotp(p.pendingTotpSecret, code))) return json({ error: "کۆدی Authenticator هەڵەیە" }, 401);
          claimedSecretHash = await hashText(p.pendingTotpSecret);
          const claim = await authRateLimitRequest(env, "/totp-setup-claim", { secretHash: claimedSecretHash });
          if (!claim.claimed) return json({ error: "ئەم setup ـە پێشتر پشتڕاست کراوەتەوە؛ تکایە دووبارە setup بکە." }, 409);
          await authRateLimitRequest(env, "/totp-setup-clear", { ipHash });
          const backupCode = crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase();
          p.totpSecret = p.pendingTotpSecret;
          p.totpEnabled = true;
          // Rotate the session generation so all previously issued sessions
          // become invalid immediately after MFA is enabled.
          p.authVersion = Number(p.authVersion || 0) + 1;
          p.backupHash = await hashText(backupCode);
          delete p.pendingTotpSecret;
          delete p.pendingTotpAt;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(p));
          return json({ ok: true, backupCode, message: "Google Authenticator چالاک کرا. کۆدی گەڕاندنەوە تەنها یەکجار پیشان دەدرێت." });
        } catch (error) {
          if (claimedSecretHash) {
            try { await authRateLimitRequest(env, "/totp-setup-release", { secretHash: claimedSecretHash }); } catch {}
          }
          if (error?.status === 503) return json({ error: "خزمەتگوزاری پاراستنی Authenticator بەردەست نییە؛ دواتر هەوڵ بدە." }, 503);
          return json({ error: "نەتوانرا Authenticator چالاک بکرێت" }, 400);
        }
      }
      if (url.pathname === "/api/wallet/reconcile" && request.method === "POST") {
        // Read-only wallet inspection using a public address only.
        const declaredLength = request.headers.get("Content-Length");
        if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 128)) {
          return json({ error: "Wallet request is malformed or too large" }, 413);
        }
        if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json({ error: "JSON content type required" }, 415);
        }
        let raw, body;
        try {
          raw = await request.text();
          const actualLength = new TextEncoder().encode(raw).length;
          if (actualLength > 128) return json({ error: "Wallet request is too large" }, 413);
          if (declaredLength !== null && Number(declaredLength) !== actualLength) {
            return json({ error: "Content-Length does not match request body" }, 400);
          }
          body = JSON.parse(raw);
        } catch {
          return json({ error: "Wallet request JSON is malformed" }, 400);
        }
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).join(",") !== "owner" || typeof body.owner !== "string") {
          return json({ error: "Only a public wallet owner address is accepted" }, 400);
        }
        try {
          const snapshot = await reconcileWalletReadOnly({
            owner: body.owner,
            getBalance: (owner, config) => rpc("getBalance", [owner, config], env),
            getTokenAccountsByOwner: (owner, programId, config) =>
              rpc("getTokenAccountsByOwner", [owner, { ...config, programId }], env)
          });
          if (!snapshot.ok) return json({ error: snapshot.reason }, 400);
          return json({ ok: true, wallet: snapshot });
        } catch {
          return json({ error: "Finalized wallet RPC reconciliation unavailable; no paper or live state changed" }, 503);
        }
      }
      if (url.pathname === "/api/live-order/lifecycle" && request.method === "POST") {
        // Administrative bookkeeping only. This endpoint never signs or submits a transaction.
        try {
          if (!(await authorizedFreshMfa(request, env))) {
            return json({ error: "Fresh MFA verification required for live-order lifecycle changes" }, 401);
          }
        } catch {
          return json({ error: "Authentication service unavailable; lifecycle request denied" }, 503);
        }
        const contentLength = request.headers.get("Content-Length");
        if (contentLength !== null &&
            (!/^\d+$/.test(contentLength) || Number(contentLength) > 2048)) {
          return json({ error: "Lifecycle request is too large or malformed" }, 413);
        }
        if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json({ error: "JSON content type required" }, 415);
        }
        let body;
        try {
          const raw = await request.text();
          const actualLength = new TextEncoder().encode(raw).length;
          if (actualLength > 2048) return json({ error: "Lifecycle request is too large" }, 413);
          if (contentLength !== null && Number(contentLength) !== actualLength) {
            return json({ error: "Content-Length does not match request body" }, 400);
          }
          body = JSON.parse(raw);
        } catch {
          return json({ error: "Lifecycle request JSON is malformed" }, 400);
        }
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            typeof body.operation !== "string") {
          return json({ error: "Invalid lifecycle operation" }, 400);
        }
        try {
          if (body.operation === "create") {
            if (Object.keys(body).sort().join(",") !== "operation,record" ||
                !body.record || typeof body.record !== "object" || Array.isArray(body.record)) {
              return json({ error: "Invalid create lifecycle payload" }, 400);
            }
            // The Durable Object computes the canonical immutable-record
            // fingerprint inside its trusted boundary; never forward a caller hash.
            const result = await liveOrderLedgerRequest(env, "/create-order", {
              record: body.record
            });
            return json({ ok: true, ...result });
          }
          if (body.operation === "transition") {
            if (Object.keys(body).sort().join(",") !==
                "expectedVersion,metadata,nextStatus,operation,orderId" ||
                !["validated", "submitted", "reconciliation_required", "rejected"].includes(body.nextStatus)) {
              return json({ error: "Invalid or disallowed lifecycle transition" }, 400);
            }
            const result = await liveOrderLedgerRequest(env, "/transition-order", {
              orderId: body.orderId,
              expectedVersion: body.expectedVersion,
              nextStatus: body.nextStatus,
              metadata: body.metadata
            });
            return json({ ok: true, ...result });
          }
          if (body.operation === "reconcile") {
            if (Object.keys(body).sort().join(",") !== "expectedVersion,operation,orderId") {
              return json({ error: "Invalid reconcile lifecycle payload" }, 400);
            }
            const result = await liveOrderLedgerRequest(env, "/reconcile-order", {
              orderId: body.orderId, expectedVersion: body.expectedVersion
            });
            return json({ ok: true, ...result });
          }
          return json({ error: "Unsupported lifecycle operation" }, 400);
        } catch (error) {
          return json({
            error: error?.status === 503
              ? "Live-order lifecycle service unavailable; no transaction was signed or submitted"
              : error.message || "Lifecycle request rejected",
            ...(error?.result?.reason ? { reason: error.result.reason } : {})
          }, error?.status || 400);
        }
      }
      if (url.pathname === "/api/live-order/evidence" && request.method === "POST") {
        // Read-only preparation endpoint. It never builds, signs, or submits a transaction.
        // Require the existing authenticated dashboard session before invoking
        // paid/remote risk and quote providers or reserving durable evidence.
        try {
          if (!(await authorized(request, env))) {
            return json({ error: "Authentication required for live-order evidence preparation" }, 401);
          }
        } catch {
          return json({ error: "Authentication service unavailable; evidence request denied" }, 503);
        }
        if (env.LIVE_ORDER_EVIDENCE_HMAC_SECRET === undefined ||
            typeof env.LIVE_ORDER_EVIDENCE_HMAC_SECRET !== "string" ||
            env.LIVE_ORDER_EVIDENCE_HMAC_SECRET.length < 32) {
          return json({ error: "Server-side evidence attestation is not configured" }, 503);
        }
        const contentLengthHeader = request.headers.get("Content-Length");
        if (contentLengthHeader !== null &&
            (!/^\d+$/.test(contentLengthHeader) || Number(contentLengthHeader) > 2048)) {
          return json({ error: "Evidence request is too large or malformed" }, 413);
        }
        try {
          // Read and validate actual bytes, content type, declared length, JSON,
          // and the strict field allowlist in a separately unit-tested parser.
          const rawBody = await request.text();
          const body = parseLiveOrderEvidenceRequest({
            rawBody,
            contentType: request.headers.get("Content-Type"),
            contentLength: contentLengthHeader
          });
          const binding = {
            idempotencyKey: body.idempotencyKey,
            inputMint: body.inputMint,
            outputMint: body.outputMint,
            amountAtomic: body.amountAtomic
          };
          const evidence = await prepareLiveOrderEvidence({
            binding,
            secret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
            inspectRisk: mint => inspectMint(mint, env),
            fetchQuote: args => fetchJupiterQuote({
              ...args,
              apiKey: env.JUPITER_API_KEY
            })
          });
          if (!env.LIVE_ORDER_LEDGER) {
            return json({ error: "Durable evidence reservation is unavailable; no order was submitted" }, 503);
          }
          const ledgerId = env.LIVE_ORDER_LEDGER.idFromName("live-order-evidence");
          const ledgerStub = env.LIVE_ORDER_LEDGER.get(ledgerId);
          const reservationResponse = await ledgerStub.fetch("https://live-order-ledger.internal/reserve-evidence", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ binding, attestation: evidence.attestation })
          });
          const reservation = await reservationResponse.json();
          if (!reservationResponse.ok) {
            return json({ error: reservation.error || reservation.reason || "Evidence reservation rejected" }, reservationResponse.status);
          }
          return json({ ok: true, evidence, reservation: reservation.reservation });
        } catch (error) {
          if (error?.code === "RISK_REJECTED") {
            return json({ ok: false, error: "Token risk checks rejected this evidence request", reasons: error.reasons || [] }, 422);
          }
          if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 499) {
            return json({ error: error.message }, error.status);
          }
          return json({ error: "Evidence providers or attestation service unavailable; request failed closed and no order was submitted" }, 503);
        }
      }
      if (url.pathname === "/api/market-prices" && request.method === "POST") {
        try {
          const state = await readState(env);
          const open = state.trades.filter(t => !t.sold);
          if (!open.length) return json({ ok: true, prices: {} });
          const addresses = [...new Set(open.map(t => t.mint).filter(Boolean))].slice(0, 30);
          const data = await getDexJson(
            "https://api.dexscreener.com/latest/dex/tokens/" + addresses.map(encodeURIComponent).join(","),
            env, 30
          );
          const best = new Map();
          for (const pair of (data.pairs || []).filter(p => p.chainId === "solana")) {
            const mint = pair.baseToken?.address;
            if (!mint) continue;
            if (!best.has(mint) || Number(pair.liquidity?.usd || 0) > Number(best.get(mint).liquidity?.usd || 0)) best.set(mint, pair);
          }
          const prices = {};
          for (const trade of open) {
            const price = Number(best.get(trade.mint)?.priceUsd || 0);
            if (price > 0) prices[trade.mint] = price;
          }
          // Display-only prices: never change balance or close trades from a browser poll.
          return json({ ok: true, prices });
        } catch (error) {
          return json({ error: "Market price lookup failed: " + String(error?.message || error) }, 503);
        }
      }
      if (url.pathname === "/api/state/status" && request.method === "GET") {
        return json(await coordinatorRequest(env, "status"));
      }
      if (url.pathname === "/api/state/import" && request.method === "POST") {
        if (!(await authorizedFreshMfa(request, env))) return json({ error: "Fresh MFA verification required for Paper migration" }, 403);
        if (request.headers.get("X-Paper-Migration-Confirm") !== "IMPORT-LEGACY-PAPER-STATE-V1") {
          return json({ error: "Explicit one-time migration confirmation required" }, 400);
        }
        try {
          const body = await request.json();
          if (!body || typeof body !== "object" || Array.isArray(body) ||
              Object.keys(body).some(key => !["balance", "trades", "autoEnabled", "paused", "scannedMints", "deferredMints", "lastRunAt", "lastMessage", "lastScanReport", "updatedAt"].includes(key)) ||
              typeof body.balance !== "number" || !Number.isFinite(body.balance) || body.balance < 0 ||
              !Array.isArray(body.trades) || body.trades.length > 500) return json({ error: "Invalid legacy Paper state" }, 400);
          const trades = body.trades.map((row, index) => {
            if (!row || typeof row !== "object" || Array.isArray(row) ||
                !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(row.mint || "")) ||
                !Number.isFinite(Number(row.amount)) || Number(row.amount) <= 0 ||
                !Number.isFinite(Number(row.tokens)) || Number(row.tokens) <= 0 ||
                !Number.isFinite(Number(row.buyPrice)) || Number(row.buyPrice) <= 0 ||
                (row.sold !== undefined && typeof row.sold !== "boolean") ||
                (row.id !== undefined && (typeof row.id !== "string" || !row.id || row.id.length > 80)) ||
                (row.boughtAt !== undefined && (typeof row.boughtAt !== "string" || row.boughtAt.length > 64))) {
              throw new Error("Legacy Paper trade row is invalid");
            }
            // Older browser trades had no stable position ID. Assign one
            // deterministically so an ambiguous migration retry is identical
            // and every imported open position remains manually sellable.
            const id = row.id || ("legacy-" + index + "-" + String(row.mint).slice(-8));
            const boughtAt = row.boughtAt || "1970-01-01T00:00:00.000Z";
            return { ...row, id, boughtAt, mode: "paper" };
          });
          const idempotencyKey = request.headers.get("Idempotency-Key") || "";
          if (!/^[A-Za-z0-9:_-]{16,160}$/.test(idempotencyKey)) return json({ error: "Idempotency-Key required" }, 400);
          const nextState = cleanState({ ...body, trades, autoEnabled: false, paused: false });
          const requestHash = await hashText(JSON.stringify(nextState));
          const result = await coordinatorRequest(env, "import-once", { idempotencyKey, requestHash, state: nextState });
          return json({ ok: true, migration: "legacy-browser-paper-v1", replay: result.replay === true,
            state: { ...result.state, mode: "paper" } });
        } catch (error) { return json({ error: String(error?.message || error) }, Number(error?.status) || 400); }
      }
      if (url.pathname === "/api/state" && request.method === "GET") {
        const state = await readStoredState(env);
        return json({ ...(state || cleanState(null)), mode: "paper" });
      }
      if (url.pathname === "/api/paper-buy" && request.method === "POST") {
        try {
          const body = await request.json();
          if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "mint")) return json({ error: "Invalid Paper Buy request" }, 400);
          const mint = String(body.mint || "").trim(), idempotencyKey = request.headers.get("Idempotency-Key") || "";
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || !/^[A-Za-z0-9:_-]{16,160}$/.test(idempotencyKey)) return json({ error: "Valid mint and Idempotency-Key required" }, 400);
          const requestHash = await hashText(["buy", mint, "5.00", "manual"].join("\\n"));
          const identity = { idempotencyKey, requestHash, action: "buy" };
          const prior = await coordinatorRequest(env, "operation/read", identity);
          if (prior.found) return json({ ...prior.result, replay: true, state: { ...prior.state, mode: "paper" } });
          const snapshot = await coordinatorRequest(env, "snapshot");
          if (!snapshot.initialized || !snapshot.state) return json({ error: "Paper state is not initialized; explicit setup required" }, 409);
          const state = cleanState(snapshot.state);
          if (state.trades.some(trade => trade.mode !== "paper")) return json({ error: "Non-Paper history found; operation blocked" }, 409);
          if (state.balance < 5) return json({ error: "Insufficient Paper balance" }, 409);
          if (state.trades.filter(trade => !trade.sold).length >= MAX_OPEN_POSITIONS) return json({ error: "Maximum open Paper positions reached" }, 409);
          if (state.trades.some(trade => trade.mint === mint)) return json({ error: "Mint already exists in Paper history" }, 409);
          const trustedTime = await checkTrustedTime(env);
          if (!trustedTime.ok) return json({ error: "Paper Buy blocked: " + trustedTime.reason }, 503);
          const inspection = await inspectMint(mint, env);
          if (!inspection.ok) return json({ error: "Paper Buy safety checks rejected the mint", reasons: inspection.reasons || [] }, 409);
          const agreement = await checkPriceAgreement(mint, env);
          if (!agreement.ok) return json({ error: "Paper Buy blocked: " + agreement.reason }, 503);
          // Re-attest immediately before creating the simulated fill so lengthy
          // market/RPC checks cannot leave the trusted timestamp stale.
          const commitTime = await checkTrustedTime(env);
          if (!commitTime.ok) return json({ error: "Paper Buy blocked: " + commitTime.reason }, 503);
          const quoteFreshness = evaluateTrustedTimeQuoteWindow({
            ...agreement.quoteWindow,
            commitTimestampMs: commitTime.timestampMs,
            commitUncertaintyMs: commitTime.uncertaintyMs,
            maxAgeMs: PAPER_QUOTE_MAX_AGE_MS,
            allowedFutureMs: 30_000
          });
          if (!quoteFreshness.ok) {
            return json({ error: "Paper Buy blocked: " + quoteFreshness.reason }, 503);
          }
          const now = new Date(commitTime.timestampMs).toISOString(), fillPrice = agreement.dexPriceUsd * (1 + SLIPPAGE_PCT / 100);
          const trade = {
            id: crypto.randomUUID(), mint, name: inspection.market?.baseToken?.name || "Unknown token",
            symbol: inspection.market?.baseToken?.symbol || "", imageUrl: inspection.market?.imageUrl || inspection.market?.info?.imageUrl || null,
            amount: 5, buyPrice: fillPrice, quotedPrice: agreement.dexPriceUsd, currentPrice: agreement.dexPriceUsd,
            peakPrice: fillPrice, lastPriceAt: now, tokens: 5 / fillPrice, sold: false, boughtAt: now,
            mode: "paper", riskChecks: "passed", entry: entryFeatures(inspection)
          };
          const nextState = { ...state, balance: Number((state.balance - 5).toFixed(2)), trades: [...state.trades, trade] };
          const committed = await coordinatorRequest(env, "operation/commit", {
            ...identity, expectedVersion: snapshot.version, state: nextState, result: { ok: true, action: "buy", trade }
          });
          return json({ ...committed.result, replay: committed.replay === true, state: { ...committed.state, mode: "paper" } });
        } catch (error) { return json({ error: "Paper Buy failed closed: " + String(error?.message || error) }, Number(error?.status) || 503); }
      }
      if (url.pathname === "/api/paper-sell" && request.method === "POST") {
        try {
          const body = await request.json();
          if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["mint", "positionId", "amount"].includes(key))) return json({ error: "Invalid Paper Sell request" }, 400);
          const mint = String(body.mint || "").trim(), positionId = typeof body.positionId === "string" ? body.positionId : "", amount = typeof body.amount === "string" ? body.amount : "";
          const idempotencyKey = request.headers.get("Idempotency-Key") || "";
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || !positionId || positionId.length > 80 ||
              !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,18})?$/.test(amount) || !(Number(amount) > 0) ||
              !/^[A-Za-z0-9:_-]{16,160}$/.test(idempotencyKey)) return json({ error: "Invalid Paper Sell identity or quantity" }, 400);
          const requestHash = await hashText(["sell", mint, amount, positionId, "manual"].join("\\n"));
          const identity = { idempotencyKey, requestHash, action: "sell" };
          const prior = await coordinatorRequest(env, "operation/read", identity);
          if (prior.found) return json({ ...prior.result, replay: true, state: { ...prior.state, mode: "paper" } });
          const snapshot = await coordinatorRequest(env, "snapshot");
          if (!snapshot.initialized || !snapshot.state) return json({ error: "Paper state is not initialized" }, 409);
          const state = cleanState(snapshot.state);
          if (state.trades.some(trade => trade.mode !== "paper")) return json({ error: "Non-Paper history found; operation blocked" }, 409);
          const index = state.trades.findIndex(trade => trade.mode === "paper" && trade.mint === mint && String(trade.id || trade.boughtAt || "") === positionId);
          if (index < 0) return json({ error: "Paper position not found" }, 404);
          const trade = state.trades[index];
          if (trade.sold) return json({ error: "Paper position already closed" }, 409);
          const tokens = Number(trade.tokens);
          if (!Number.isFinite(tokens) || tokens <= 0 || Math.abs(tokens - Number(amount)) > Math.max(1e-12, tokens * 1e-10)) return json({ error: "Sell quantity mismatch" }, 409);
          const currentPrice = Number(trade.currentPrice), priceAt = Date.parse(trade.lastPriceAt || "");
          if (!Number.isFinite(currentPrice) || currentPrice <= 0 || !Number.isFinite(priceAt) || priceAt > Date.now() + 30000 || Date.now() - priceAt > 5 * 60 * 1000) return json({ error: "Paper price is stale; refresh before selling" }, 503);
          const sellPrice = currentPrice * (1 - SLIPPAGE_PCT / 100), saleValue = Number((tokens * sellPrice).toFixed(2));
          if (!(saleValue >= Number(trade.amount || 5) * MIN_SELL_RETURN)) return json({ error: "Paper Sell return below safety floor" }, 409);
          const closed = { ...trade, sold: true, sellPrice, saleValue, soldAt: new Date().toISOString(), sellReason: "manual" };
          const trades = [...state.trades]; trades[index] = closed;
          const nextState = { ...state, balance: Number((state.balance + saleValue).toFixed(2)), trades };
          const committed = await coordinatorRequest(env, "operation/commit", {
            ...identity, expectedVersion: snapshot.version, state: nextState, result: { ok: true, action: "sell", trade: closed }
          });
          return json({ ...committed.result, replay: committed.replay === true, state: { ...committed.state, mode: "paper" } });
        } catch (error) { return json({ error: "Paper Sell failed closed: " + String(error?.message || error) }, Number(error?.status) || 503); }
      }
      if (url.pathname === "/api/state" && request.method === "PUT") {
        return json({ error: "State replacement disabled; use authenticated Paper Buy/Sell endpoints" }, 405);
      }
      if (url.pathname === "/api/automation" && request.method === "POST") {
        try {
          const body = await request.json();
          const patch = {};
          if (typeof body.enabled === "boolean") patch.autoEnabled = body.enabled;
          if (typeof body.paused === "boolean") patch.paused = body.paused;
          if (!Object.keys(patch).length) return json({ error: "Invalid settings" }, 400);
          const result = await patchPaperState(env, patch);
          return json({ ok: true, state: result.state });
        } catch (error) {
          return json({ error: "Invalid settings" }, error.status || 400);
        }
      }
      return json({ error: "Not found" }, 404);
    }
    const assetUrl = new URL(request.url);
    const isDashboardHtml = assetUrl.pathname === "/" || assetUrl.pathname === "/index.html";
    if (assetUrl.pathname === "/") assetUrl.pathname = "/index.html";

    // Fetch the dashboard as a clean GET and rebuild its HTML response.
    // This avoids forwarding browser navigation headers or stale encoding/length
    // metadata from the incoming request to the static-assets binding.
    const assetRequest = new Request(assetUrl, { method: "GET" });
    const assetResponse = await env.ASSETS.fetch(assetRequest);
    if (isDashboardHtml && assetResponse.ok) {
      const html = await assetResponse.text();
      return new Response(html, {
        status: assetResponse.status,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache",
          "X-Solana-Smart-Bot-Build": buildId
        }
      });
    }

    const assetHeaders = new Headers(assetResponse.headers);
    assetHeaders.set("X-Solana-Smart-Bot-Build", buildId);
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers: assetHeaders
    });
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async () => {
      const startedAt = Date.now();
      rpcDiagnostics = { successes: [], errors: [] };
      // Do not let a scheduled cycle create a timestamped default state.
      // The dashboard uses the absence of initialized server state to detect
      // whether legacy browser paper-trading data still needs migration.
      const state = await readStoredState(env);
      if (!state) {
        console.info("Server cycle skipped: paper-trading state is not initialized.");
        return;
      }
      let sold = 0;
      let refreshWarning = "";
      let buyMessage = "";
      let buyWarning = "";

      // A temporary price-refresh failure must not prevent discovery and paper buys.
      try {
        sold = await refreshTrades(state, env);
      } catch (error) {
        refreshWarning = String(error?.message || error);
        console.error("Trade refresh warning", {
          error: refreshWarning,
          durationMs: Date.now() - startedAt
        });
      }

      // Run discovery independently so one subsystem cannot silently block the other.
      try {
        buyMessage = await autoBuy(state, env);
      } catch (error) {
        buyWarning = String(error?.message || error);
        console.error("Auto-buy warning", {
          error: buyWarning,
          durationMs: Date.now() - startedAt
        });
      }

      state.lastRunAt = new Date().toISOString();
      const warnings = [
        refreshWarning ? "Price refresh warning: " + refreshWarning : "",
        buyWarning ? "Auto-buy warning: " + buyWarning : ""
      ].filter(Boolean);
      const rpcSummary = rpcDiagnostics.successes.length
        ? " RPC responded: " + [...new Set(rpcDiagnostics.successes)].join(", ") + "."
        : " No successful RPC response was confirmed in this cycle.";
      const rpcErrors = rpcDiagnostics.errors.length
        ? " RPC errors: " + [...new Set(rpcDiagnostics.errors)].join(" | ") + "."
        : "";
      state.lastMessage = (warnings.length
        ? "Server cycle completed with warning. Sold: " + sold + ". " +
          (buyMessage || "Auto-buy not completed.") + " " + warnings.join(" | ")
        : "Server cycle complete. Sold: " + sold + ". " + buyMessage) + rpcSummary + rpcErrors;
      try {
        await saveState(env, state);
      } catch (error) {
        if (error?.status === 409) {
          console.warn("Server cycle discarded: paper state changed while this cycle was running.", {
            durationMs: Date.now() - startedAt
          });
          return;
        }
        throw error;
      }

      // Safe operational log: never include secrets, wallet data, or API keys.
      console.info("Server cycle finished", {
        sold,
        message: buyMessage,
        warnings,
        rpcResponded: [...new Set(rpcDiagnostics.successes)],
        rpcErrors: [...new Set(rpcDiagnostics.errors)],
        openTrades: state.trades.filter(t => !t.sold).length,
        scannedMints: state.scannedMints.length,
        durationMs: Date.now() - startedAt
      });
    })());
  }
};
