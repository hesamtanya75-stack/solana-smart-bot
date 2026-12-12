import { isAcceptableRugCheckScore } from "./rugcheck-score.js";
export { PaperStateCoordinator } from "./paper-state-coordinator.js";
export { LiveOrderLedgerObject } from "./live-order-ledger-object.js";
import { resolveSolanaRpcEndpoints } from "./solana-rpc-config.js";
import { fetchJupiterQuote } from "./jupiter-quote-client.js";
import { prepareLiveOrderEvidence } from "./live-order-evidence-service.js";
import { parseLiveOrderEvidenceRequest } from "./live-order-evidence-request.js";
import { reconcileWalletReadOnly } from "./solana-wallet-reconciliation.js";
import { parseRpcBatchResponse, parseRpcSingleResponse } from "./solana-rpc-response.js";
import { calculateCompleteHolderConcentration } from "./holder-concentration.js";
import { buildCompleteHolderEnumeration } from "./holder-enumeration.js";
export { MfaRateLimiter } from "./mfa-rate-limiter.js";

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
async function readBoundedRequestText(request, maxBytes) {
  const reader = request?.body?.getReader?.();
  if (!reader) {
    if (request?.body === null) return { text: "", byteLength: 0 };
    throw new Error("Request body stream is unavailable");
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error("Request body stream is invalid");
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        const error = new Error("Request body exceeds the safe size limit");
        error.code = "BODY_TOO_LARGE";
        error.status = 413;
        throw error;
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error?.code === "BODY_TOO_LARGE") throw error;
    throw new Error("Request body could not be read");
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      byteLength: total
    };
  } catch {
    throw new Error("Request body is not valid UTF-8");
  }
}
async function readBoundedJsonRequest(request, maxBytes) {
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    const error = new Error("JSON content type required");
    error.status = 415;
    throw error;
  }
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null &&
      (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) {
    const error = new Error("Request body is too large or malformed");
    error.status = 413;
    throw error;
  }
  const { text: raw, byteLength } = await readBoundedRequestText(request, maxBytes);
  if (declaredLength !== null && Number(declaredLength) !== byteLength) {
    const error = new Error("Content-Length does not match request body");
    error.status = 400;
    throw error;
  }
  let body;
  try { body = JSON.parse(raw); } catch {
    const error = new Error("Request body is not valid JSON");
    error.status = 400;
    throw error;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    const error = new Error("JSON request body must be an object");
    error.status = 400;
    throw error;
  }
  return body;
}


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

function mintDetails(account) {
  const value = account?.value;
  if (!value) throw new Error("Mint account unavailable");
  let mintAuthority = null, freezeAuthority = null, extensions = [];
  const parsed = value.data?.parsed?.info;
  if (parsed) {
    mintAuthority = !!parsed.mintAuthority;
    freezeAuthority = !!parsed.freezeAuthority;
  }
  const raw = value.data;
  if (Array.isArray(raw) && typeof raw[0] === "string") {
    const bytes = Uint8Array.from(atob(raw[0]), c => c.charCodeAt(0));
    if (bytes.length >= 82) {
      const u32 = i => (bytes[i] | (bytes[i+1] << 8) | (bytes[i+2] << 16) | (bytes[i+3] << 24)) >>> 0;
      const ma = u32(0), fa = u32(46);
      if (ma <= 1 && fa <= 1) {
        mintAuthority = ma === 1;
        freezeAuthority = fa === 1;
      }
    }
    if (bytes.length >= 166) {
      let offset = 166;
      while (offset + 4 <= bytes.length) {
        const type = bytes[offset] | (bytes[offset+1] << 8);
        const length = bytes[offset+2] | (bytes[offset+3] << 8);
        if (type === 0 && length === 0) break;
        if (offset + 4 + length > bytes.length) break;
        extensions.push(type);
        offset += 4 + length;
      }
    }
  }
  return { mintAuthority, freezeAuthority, extensions, owner: value.owner };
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

function isSolanaPublicKeyShape(value) {
  return typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

async function coordinatePreparedLiveOrder({ request, env, body }) {
  try {
    if (!(await authorized(request, env))) return json({ error: "Authentication required for coordinated order reservation" }, 401);
  } catch {
    return json({ error: "Authentication service unavailable; coordinated reservation denied" }, 503);
  }
  if (!env.LIVE_ORDER_LEDGER ||
      typeof env.LIVE_ORDER_EVIDENCE_HMAC_SECRET !== "string" ||
      env.LIVE_ORDER_EVIDENCE_HMAC_SECRET.length < 32) {
    return json({ error: "Coordinated order ledger or evidence integrity is not configured" }, 503);
  }
  const maxSlippageRaw = env.LIVE_ORDER_MAX_SLIPPAGE_BPS;
  const maxFeeLamports = env.LIVE_ORDER_MAX_FEE_LAMPORTS;
  if (typeof maxSlippageRaw !== "string" || !/^([1-9][0-9]{0,3})$/.test(maxSlippageRaw) ||
      Number(maxSlippageRaw) > 3000 ||
      typeof maxFeeLamports !== "string" || !/^[1-9][0-9]{0,39}$/.test(maxFeeLamports)) {
    return json({ error: "Server slippage or fee policy is missing or invalid" }, 503);
  }
  try {
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",") !== "amountAtomic,attestation,idempotencyKey,inputMint,outputMint,owner" ||
        typeof body.idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{16,128}$/.test(body.idempotencyKey) ||
        !isSolanaPublicKeyShape(body.inputMint) || !isSolanaPublicKeyShape(body.outputMint) ||
        body.inputMint !== "So11111111111111111111111111111111111111112" ||
        body.inputMint === body.outputMint ||
        typeof body.amountAtomic !== "string" || !/^[1-9][0-9]{0,39}$/.test(body.amountAtomic) ||
        !isSolanaPublicKeyShape(body.owner) ||
        !body.attestation || typeof body.attestation !== "object" || Array.isArray(body.attestation)) {
      return json({ error: "Coordinated reservation fields are invalid; only wrapped-SOL input is supported" }, 400);
    }
    const expectedBinding = {
      idempotencyKey: body.idempotencyKey,
      inputMint: body.inputMint,
      outputMint: body.outputMint,
      amountAtomic: body.amountAtomic,
      owner: body.owner
    };
    const verified = await prepareLiveOrderEvidence.verifyAttestation({
      attestation: body.attestation,
      expectedBinding,
      secret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
    });
    if (!verified.ok) return json({ error: "Server-attested quote, risk evidence, or wallet binding is invalid or expired" }, 400);
    const quote = verified.payload.quote;
    const minimumOutput = (BigInt(quote.outputAmountAtomic) * (10000n - BigInt(maxSlippageRaw))) / 10000n;
    if (minimumOutput <= 0n) return json({ error: "Trusted minimum output is zero under the configured slippage policy" }, 400);
    const sessionToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!sessionToken) return json({ error: "Authenticated wallet session is required" }, 401);
    const sessionBinding = await hashText(sessionToken);
    const now = Date.now();
    const evidenceDigest = await hashText(JSON.stringify({
      payload: verified.payload, signature: body.attestation.signature
    }));
    const record = {
      orderId: body.idempotencyKey,
      status: "created",
      createdAt: now,
      evidenceDigest,
      evidencePreparedAt: verified.payload.issuedAt,
      evidenceExpiresAt: verified.payload.expiresAt,
      settlementBinding: {
        owner: body.owner,
        inputMint: body.inputMint,
        outputMint: body.outputMint,
        inputAmountAtomic: body.amountAtomic,
        minimumOutputAtomic: minimumOutput.toString(),
        maxFeeLamports
      }
    };
    const budget = {
      reservationId: body.idempotencyKey,
      amountLamports: body.amountAtomic,
      feeLamports: maxFeeLamports,
      owner: body.owner,
      sessionBinding
    };
    const ledgerId = env.LIVE_ORDER_LEDGER.idFromName("live-order-evidence");
    const ledgerStub = env.LIVE_ORDER_LEDGER.get(ledgerId);
    const response = await ledgerStub.fetch("https://live-order-ledger.internal/reserve-coordinated-order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ record, budget })
    });
    let result;
    try { result = await response.json(); } catch {
      return json({ error: "Atomic coordinator returned an invalid response" }, 503);
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      return json({ error: "Atomic coordinator returned an invalid response" }, 503);
    }
    return json({
      ...result,
      policy: { maxSlippageBps: Number(maxSlippageRaw), minimumOutputAtomic: minimumOutput.toString() },
      execution: "not-authorized"
    }, response.status);
  } catch (error) {
    if (error?.code === "BODY_TOO_LARGE") return json({ error: "Coordinated reservation body is too large" }, 413);
    return json({ error: "Coordinated order reservation failed closed; no transaction was authorized" }, 503);
  }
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
        return json({ ok: asset.ok, status: asset.status, contentType: asset.headers.get("Content-Type"), bytes: new TextEncoder().encode(html).length, hasDashboardTitle: html.includes("پشکنەری زیرەکی کۆینی سولانا"), hasPremiumDesign: html.includes('id="SB_REFERENCE_DESIGN_SYSTEM"') && html.includes("SOLANA SMART BOT"), hasReferenceDesignSystem: html.includes('id="SB_REFERENCE_DESIGN_SYSTEM"'), hasOldClaudeSkin: html.includes("SB_CLAUDE_SKIN"), hasLegacyPremiumSection: html.includes("FINAL PREMIUM DASHBOARD V2"), styleTags: [...html.matchAll(/<style\b[^>]*>/gi)].map(match => match[0]), hasLoginPanel: html.includes("serverLogin") });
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
        const { password } = await readBoundedJsonRequest(request, 1024);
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
        if (error?.code === "BODY_TOO_LARGE") return json({ error: "Request body is too large" }, 413);
        if (error?.status && error.status !== 503) return json({ error: error.message }, error.status);
        if (error?.status === 503) return json({ error: "خزمەتگوزاری پاراستنی چوونەژوورەوە بەردەست نییە؛ دواتر هەوڵ بدە." }, 503);
        return json({ error: "داواکاری هەڵەیە" }, 400);
      }
    }
    if (url.pathname === "/api/login/totp" && request.method === "POST") {
      try {
        const { challengeId, code } = await readBoundedJsonRequest(request, 1024);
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
          // Persist the authenticated session before consuming a one-time backup
          // code. If session persistence fails, the user can safely retry with
          // the still-valid backup credential.
          const token = crypto.randomUUID();
          const expiresAt = Date.now() + SESSION_MS;
          await env.BOT_STATE.put("session:" + token, JSON.stringify({ expiresAt, authVersion: Number(profile.authVersion || 0) }), { expirationTtl: Math.ceil(SESSION_MS / 1000) });
          if (backupCodeUsed) {
            // The atomic credential claim prevents concurrent reuse while this
            // one-time backup hash is removed from the profile.
            profile.backupHash = null;
            try {
              await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
            } catch (error) {
              try { await env.BOT_STATE.delete("session:" + token); } catch {}
              throw error;
            }
          }
          // These operations only clear stale throttling/challenge records. A
          // cleanup outage must not consume a credential and strand a valid
          // login after its session has already been persisted.
          try { await authRateLimitRequest(env, "/mfa-clear", { ipHash, challengeId }); } catch {}
          try { await env.BOT_STATE.delete(ipFailureKey); } catch {}
          try { await env.BOT_STATE.delete(key); } catch {}
          return json({ ok: true, token });
        } catch (error) {
          try { await authRateLimitRequest(env, "/mfa-credential-release", { credentialHash: credentialClaimHash }); } catch {}
          try { await authRateLimitRequest(env, "/mfa-challenge-release", { challengeId }); } catch {}
          throw error;
        }
      } catch (error) {
        if (error?.code === "BODY_TOO_LARGE") return json({ error: "Request body is too large" }, 413);
        if (error?.status && error.status !== 503) return json({ error: error.message }, error.status);
        if (error?.status === 503) return json({ error: "خزمەتگوزاری پاراستنی MFA بەردەست نییە؛ دواتر هەوڵ بدە." }, 503);
        return json({ error: "نەتوانرا کۆدی پشتڕاستکردنەوە بپشکنرێت" }, 400);
      }
    }
    if (url.pathname.startsWith("/api/")) {
      let sessionAuthorized = false;
      try {
        sessionAuthorized = await authorized(request, env);
      } catch {
        return json({ error: "Authentication service unavailable; request denied" }, 503);
      }
      if (!sessionAuthorized) return json({ error: "Unauthorized" }, 401);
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
          const body = await readBoundedJsonRequest(request, 1024);
          if (Object.keys(body).some(key => !["email", "phone"].includes(key)) ||
              Object.keys(body).some(key => typeof body[key] !== "string")) {
            return json({ error: "Profile contains unsupported or invalid fields" }, 400);
          }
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
        } catch (error) {
          if (error?.status) return json({ error: "Profile request is invalid or too large" }, error.status);
          return json({ error: "Profile service unavailable" }, 503);
        }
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
          const body = await readBoundedJsonRequest(request, 1024);
          if (Object.keys(body).length !== 1 || typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
            return json({ error: "Authenticator confirmation code is invalid" }, 400);
          }
          const { code } = body;
          let p;
          try {
            p = await readProfile(env);
          } catch {
            const error = new Error("Authenticator profile storage is unavailable");
            error.status = 503;
            throw error;
          }
          if (!p.pendingTotpSecret || Date.now() - Number(p.pendingTotpAt || 0) > 600000) return json({ error: "کلیلی کاتی بەسەرچووە؛ setup دووبارە بکە" }, 400);
          const ip = request.headers.get("CF-Connecting-IP") || "unknown";
          const ipHash = await hashText(ip);
          const setupLimit = await authRateLimitRequest(env, "/totp-setup-attempt", { ipHash });
          if (!setupLimit.allowed) return json({ error: "هەوڵی چالاککردنی Authenticator زۆر بوو؛ ١٥ خولەک چاوەڕێ بکە." }, 429);
          if (!(await verifyTotp(p.pendingTotpSecret, code))) return json({ error: "کۆدی Authenticator هەڵەیە" }, 401);
          claimedSecretHash = await hashText(p.pendingTotpSecret);
          const claim = await authRateLimitRequest(env, "/totp-setup-claim", { secretHash: claimedSecretHash });
          if (!claim.claimed) return json({ error: "ئەم setup ـە پێشتر پشتڕاست کراوەتەوە؛ تکایە دووبارە setup بکە." }, 409);
          const backupCode = crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase();
          p.totpSecret = p.pendingTotpSecret;
          p.totpEnabled = true;
          // Rotate the session generation so all previously issued sessions
          // become invalid immediately after MFA is enabled.
          p.authVersion = Number(p.authVersion || 0) + 1;
          p.backupHash = await hashText(backupCode);
          delete p.pendingTotpSecret;
          delete p.pendingTotpAt;
          try {
            await env.BOT_STATE.put("admin_profile", JSON.stringify(p));
          } catch {
            const error = new Error("Authenticator profile storage is unavailable");
            error.status = 503;
            throw error;
          }
          // Clear failed setup attempts only after the MFA profile commit succeeds.
          // A limiter cleanup outage must not undo an otherwise durable activation.
          try { await authRateLimitRequest(env, "/totp-setup-clear", { ipHash }); } catch {}
          return json({ ok: true, backupCode, message: "Google Authenticator چالاک کرا. کۆدی گەڕاندنەوە تەنها یەکجار پیشان دەدرێت." });
        } catch (error) {
          if (claimedSecretHash) {
            try { await authRateLimitRequest(env, "/totp-setup-release", { secretHash: claimedSecretHash }); } catch {}
          }
          if (error?.code === "BODY_TOO_LARGE") return json({ error: "Request body is too large" }, 413);
          if (error?.status === 503) return json({ error: "خزمەتگوزاری پاراستنی Authenticator بەردەست نییە؛ دواتر هەوڵ بدە." }, 503);
          if ([400, 413, 415].includes(error?.status)) {
            return json({ error: "Authenticator confirmation request is invalid or too large" }, error.status);
          }
          return json({ error: "نەتوانرا Authenticator چالاک بکرێت" }, 400);
        }
      }
      if ((url.pathname === "/api/wallet/ownership/challenge" ||
           url.pathname === "/api/wallet/ownership/verify" ||
           url.pathname === "/api/wallet/ownership/status") && request.method === "POST") {
        try {
          if (!(await authorized(request, env))) {
            return json({ error: "Authentication required for wallet ownership verification" }, 401);
          }
        } catch {
          return json({ error: "Authentication service unavailable; wallet ownership denied" }, 503);
        }
        if (!env.LIVE_ORDER_LEDGER) {
          return json({ error: "Wallet ownership ledger binding is unavailable" }, 503);
        }
        const isIssue = url.pathname === "/api/wallet/ownership/challenge";
        const isVerify = url.pathname === "/api/wallet/ownership/verify";
        const maxBytes = isVerify ? 4096 : 256;
        const declaredLength = request.headers.get("Content-Length");
        if (declaredLength !== null &&
            (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) {
          return json({ error: "Wallet ownership request is too large or malformed" }, 413);
        }
        if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json({ error: "JSON content type required" }, 415);
        }
        try {
          const { text: raw, byteLength } = await readBoundedRequestText(request, maxBytes);
          if (declaredLength !== null && Number(declaredLength) !== byteLength) {
            return json({ error: "Content-Length does not match request body" }, 400);
          }
          const body = JSON.parse(raw);
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return json({ error: "Invalid wallet ownership request" }, 400);
          }
          if (isIssue || !isVerify) {
            if (Object.keys(body).join(",") !== "owner" || typeof body.owner !== "string") {
              return json({ error: "Only the public wallet address is accepted" }, 400);
            }
          } else if (Object.keys(body).sort().join(",") !== "challengeId,message,owner,signature" ||
              typeof body.owner !== "string" || typeof body.challengeId !== "string" ||
              typeof body.message !== "string" || body.message.length > 2048 ||
              typeof body.signature !== "string" || body.signature.length > 88) {
            return json({ error: "Invalid wallet ownership proof fields" }, 400);
          }
          let limit;
          try {
            const ipHash = await hashText(request.headers.get("CF-Connecting-IP") || "unknown");
            limit = await authRateLimitRequest(env, "/wallet-reconcile-attempt", { ipHash });
          } catch {
            return json({ error: "Wallet ownership rate limiter unavailable; request denied" }, 503);
          }
          if (!limit.allowed) {
            return json({ error: "Too many wallet ownership attempts; retry after the rate-limit window" }, 429);
          }
          const sessionToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
          if (!sessionToken) return json({ error: "Authenticated wallet ownership session is required" }, 401);
          const sessionBinding = await hashText(sessionToken);
          const ledgerId = env.LIVE_ORDER_LEDGER.idFromName("live-order-evidence");
          const ledgerStub = env.LIVE_ORDER_LEDGER.get(ledgerId);
          const path = isIssue ? "/wallet-ownership-issue" :
            isVerify ? "/wallet-ownership-verify" : "/wallet-ownership-status";
          const response = await ledgerStub.fetch("https://live-order-ledger.internal" + path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, sessionBinding })
          });
          let result;
          try { result = await response.json(); } catch {
            return json({ error: "Wallet ownership ledger returned an invalid response" }, 503);
          }
          return json(result, response.status);
        } catch (error) {
          if (error?.code === "BODY_TOO_LARGE") {
            return json({ error: "Wallet ownership request is too large" }, 413);
          }
          return json({ error: "Wallet ownership verification unavailable; no transaction was authorized" }, 503);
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
          const bounded = await readBoundedRequestText(request, 128);
          raw = bounded.text;
          if (declaredLength !== null && Number(declaredLength) !== bounded.byteLength) {
            return json({ error: "Content-Length does not match request body" }, 400);
          }
          body = JSON.parse(raw);
        } catch (error) {
          if (error?.code === "BODY_TOO_LARGE") {
            return json({ error: "Wallet request is too large" }, 413);
          }
          return json({ error: "Wallet request JSON is malformed" }, 400);
        }
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).join(",") !== "owner" || typeof body.owner !== "string") {
          return json({ error: "Only a public wallet owner address is accepted" }, 400);
        }
        let walletLimit;
        try {
          const ipHash = await hashText(request.headers.get("CF-Connecting-IP") || "unknown");
          walletLimit = await authRateLimitRequest(env, "/wallet-reconcile-attempt", { ipHash });
        } catch {
          return json({ error: "Wallet reconciliation rate limiter unavailable; request denied" }, 503);
        }
        if (!walletLimit.allowed) {
          return json({ error: "Too many wallet reconciliation requests; retry after the rate-limit window" }, 429);
        }
        try {
          const snapshot = await reconcileWalletReadOnly({
            owner: body.owner,
            getBalance: (owner, config) => rpc("getBalance", [owner, config], env),
            getTokenAccountsByOwner: (owner, programId, config) =>
              rpc("getTokenAccountsByOwner", [owner, { ...config, programId }], env),
            getMultipleAccounts: (addresses, config) =>
              rpc("getMultipleAccounts", [addresses, config], env)
          });
          if (!snapshot.ok) {
            const status = snapshot.reason.includes("RPC reconciliation unavailable") ? 503 : 400;
            return json({ error: snapshot.reason }, status);
          }
          return json({ ok: true, wallet: snapshot });
        } catch {
          return json({ error: "Finalized wallet RPC reconciliation unavailable; no paper or live state changed" }, 503);
        }
      }
      if (url.pathname === "/api/live-order/coordinator/reserve" && request.method === "POST") {
        // Compatibility route; evidence preparation below calls the same
        // helper directly so evidence and budget cannot be reserved separately.
        try {
          if (!(await authorized(request, env))) return json({ error: "Authentication required for coordinated order reservation" }, 401);
        } catch {
          return json({ error: "Authentication service unavailable; coordinated reservation denied" }, 503);
        }
        try {
          const { text: raw, byteLength } = await readBoundedRequestText(request, 8192);
          const declaredLength = request.headers.get("Content-Length");
          if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) !== byteLength)) {
            return json({ error: "Coordinated reservation body length is malformed" }, 400);
          }
          if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
            return json({ error: "JSON content type required" }, 415);
          }
          let body;
          try { body = JSON.parse(raw); } catch {
            return json({ error: "Coordinated reservation JSON is malformed" }, 400);
          }
          return await coordinatePreparedLiveOrder({ request, env, body });
        } catch (error) {
          if (error?.code === "BODY_TOO_LARGE") return json({ error: "Coordinated reservation body is too large" }, 413);
          return json({ error: "Coordinated order reservation failed closed; no transaction was authorized" }, 503);
        }
      }
      if ((url.pathname === "/api/live-order/budget/reserve" ||
           url.pathname === "/api/live-order/budget/release") && request.method === "POST") {
        try {
          if (!(await authorized(request, env))) {
            return json({ error: "Authentication required for wallet-bound budget reservation" }, 401);
          }
        } catch {
          return json({ error: "Authentication service unavailable; budget request denied" }, 503);
        }
        if (!env.LIVE_ORDER_LEDGER) {
          return json({ error: "Durable budget ledger binding is unavailable" }, 503);
        }
        const isReserve = url.pathname === "/api/live-order/budget/reserve";
        const maxBytes = 1024;
        const declaredLength = request.headers.get("Content-Length");
        if (declaredLength !== null &&
            (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)) {
          return json({ error: "Budget request is too large or malformed" }, 413);
        }
        if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json({ error: "JSON content type required" }, 415);
        }
        try {
          const { text: raw, byteLength } = await readBoundedRequestText(request, maxBytes);
          if (declaredLength !== null && Number(declaredLength) !== byteLength) {
            return json({ error: "Content-Length does not match request body" }, 400);
          }
          const body = JSON.parse(raw);
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return json({ error: "Invalid budget request" }, 400);
          }
          const expectedKeys = isReserve
            ? "amountLamports,feeLamports,owner,reservationId"
            : "owner,reservationId";
          if (Object.keys(body).sort().join(",") !== expectedKeys ||
              typeof body.owner !== "string" || typeof body.reservationId !== "string" ||
              (isReserve && (typeof body.amountLamports !== "string" ||
                typeof body.feeLamports !== "string"))) {
            return json({ error: "Invalid wallet-bound budget request fields" }, 400);
          }
          let limit;
          try {
            const ipHash = await hashText(request.headers.get("CF-Connecting-IP") || "unknown");
            limit = await authRateLimitRequest(env, "/live-order-budget-attempt", { ipHash });
          } catch {
            return json({ error: "Budget rate limiter unavailable; request denied" }, 503);
          }
          if (!limit.allowed) {
            return json({ error: "Too many budget requests; retry after the rate-limit window" }, 429);
          }
          const sessionToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
          if (!sessionToken) return json({ error: "Authenticated wallet session is required" }, 401);
          const sessionBinding = await hashText(sessionToken);
          const ledgerId = env.LIVE_ORDER_LEDGER.idFromName("live-order-evidence");
          const ledgerStub = env.LIVE_ORDER_LEDGER.get(ledgerId);
          const path = isReserve ? "/reserve-budget" : "/release-budget";
          const response = await ledgerStub.fetch("https://live-order-ledger.internal" + path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, sessionBinding })
          });
          let result;
          try { result = await response.json(); } catch {
            return json({ error: "Budget ledger returned an invalid response" }, 503);
          }
          return json({
            ...result,
            execution: "not-authorized",
            message: "Budget reservation is bookkeeping only; it does not authorize or submit a transaction"
          }, response.status);
        } catch (error) {
          if (error?.code === "BODY_TOO_LARGE") {
            return json({ error: "Budget request is too large" }, 413);
          }
          return json({ error: "Wallet-bound budget reservation failed closed; no transaction was authorized" }, 503);
        }
      }
      if (url.pathname === "/api/live-order/reconcile" && request.method === "POST") {
        // Authenticated, read-only chain reconciliation; it cannot sign or submit.
        try {
          if (!(await authorized(request, env))) {
            return json({ error: "Authentication required for live-order reconciliation" }, 401);
          }
        } catch {
          return json({ error: "Authentication service unavailable; reconciliation denied" }, 503);
        }
        if (!env.LIVE_ORDER_LEDGER) {
          return json({ error: "Live-order ledger binding is unavailable" }, 503);
        }
        const declaredLength = request.headers.get("Content-Length");
        if (declaredLength !== null &&
            (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 1024)) {
          return json({ error: "Reconciliation request is too large or malformed" }, 413);
        }
        if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json({ error: "JSON content type required" }, 415);
        }
        try {
          const { text: raw, byteLength: actualLength } = await readBoundedRequestText(request, 1024);
          if (declaredLength !== null && Number(declaredLength) !== actualLength) {
            return json({ error: "Content-Length does not match request body" }, 400);
          }
          const body = JSON.parse(raw);
          if (!body || typeof body !== "object" || Array.isArray(body) ||
              Object.keys(body).sort().join(",") !== "expectedVersion,orderId" ||
              typeof body.orderId !== "string" || !/^[A-Za-z0-9._:-]{16,128}$/.test(body.orderId) ||
              !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1) {
            return json({ error: "Invalid reconciliation request fields" }, 400);
          }
          let reconcileLimit;
          try {
            const ipHash = await hashText(request.headers.get("CF-Connecting-IP") || "unknown");
            reconcileLimit = await authRateLimitRequest(env, "/live-order-reconcile-attempt", { ipHash });
          } catch {
            return json({ error: "Live-order reconciliation rate limiter unavailable; request denied" }, 503);
          }
          if (!reconcileLimit.allowed) {
            return json({ error: "Too many live-order reconciliation requests; retry after the rate-limit window" }, 429);
          }
          const ledgerId = env.LIVE_ORDER_LEDGER.idFromName("live-order-evidence");
          const ledgerStub = env.LIVE_ORDER_LEDGER.get(ledgerId);
          const response = await ledgerStub.fetch("https://live-order-ledger.internal/reconcile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
          });
          let result;
          try { result = await response.json(); } catch {
            return json({ error: "Ledger reconciliation returned an invalid response" }, 503);
          }
          return json(result, response.status);
        } catch (error) {
          if (error?.code === "BODY_TOO_LARGE") {
            return json({ error: "Reconciliation request is too large" }, 413);
          }
          return json({ error: "Live-order reconciliation unavailable; no transaction was submitted" }, 503);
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
        if (!env.LIVE_ORDER_LEDGER) {
          return json({ error: "Atomic order/budget coordinator is unavailable; no evidence providers were called" }, 503);
        }
        if (typeof env.LIVE_ORDER_MAX_SLIPPAGE_BPS !== "string" ||
            !/^[1-9][0-9]{0,3}$/.test(env.LIVE_ORDER_MAX_SLIPPAGE_BPS) ||
            Number(env.LIVE_ORDER_MAX_SLIPPAGE_BPS) > 3000 ||
            typeof env.LIVE_ORDER_MAX_FEE_LAMPORTS !== "string" ||
            !/^[1-9][0-9]{0,39}$/.test(env.LIVE_ORDER_MAX_FEE_LAMPORTS)) {
          return json({ error: "Atomic order/budget policy is unavailable; no evidence providers were called" }, 503);
        }
        let evidenceLimit;
        try {
          const ipHash = await hashText(request.headers.get("CF-Connecting-IP") || "unknown");
          evidenceLimit = await authRateLimitRequest(env, "/live-order-evidence-attempt", { ipHash });
        } catch {
          return json({ error: "Live-order evidence rate limiter unavailable; request denied" }, 503);
        }
        if (!evidenceLimit.allowed) {
          return json({ error: "Too many live-order evidence requests; retry after the rate-limit window" }, 429);
        }
        const contentLengthHeader = request.headers.get("Content-Length");
        if (contentLengthHeader !== null &&
            (!/^\d+$/.test(contentLengthHeader) || Number(contentLengthHeader) > 2048)) {
          return json({ error: "Evidence request is too large or malformed" }, 413);
        }
        try {
          // Read and validate actual bytes, content type, declared length, JSON,
          // and the strict field allowlist in a separately unit-tested parser.
          const { text: rawBody } = await readBoundedRequestText(request, 2048);
          const body = parseLiveOrderEvidenceRequest({
            rawBody,
            contentType: request.headers.get("Content-Type"),
            contentLength: contentLengthHeader
          });
          const binding = {
            idempotencyKey: body.idempotencyKey,
            inputMint: body.inputMint,
            outputMint: body.outputMint,
            amountAtomic: body.amountAtomic,
            owner: body.owner
          };
          const sessionToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
          if (!sessionToken) return json({ error: "Authenticated wallet session is required" }, 401);
          const sessionBinding = await hashText(sessionToken);
          const ledgerId = env.LIVE_ORDER_LEDGER.idFromName("live-order-evidence");
          const ledgerStub = env.LIVE_ORDER_LEDGER.get(ledgerId);
          let proofResponse;
          try {
            proofResponse = await ledgerStub.fetch("https://live-order-ledger.internal/wallet-ownership-status", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ owner: body.owner, sessionBinding })
            });
          } catch {
            return json({ error: "Wallet ownership proof service unavailable; evidence preparation denied" }, 503);
          }
          let proof;
          try { proof = await proofResponse.json(); } catch {
            return json({ error: "Wallet ownership proof response invalid; evidence preparation denied" }, 503);
          }
          if (!proofResponse.ok || proof?.ok !== true || proof.verified !== true ||
              proof.ownership?.owner !== body.owner ||
              proof.ownership?.sessionBinding !== sessionBinding ||
              proof.ownership?.transactionAuthorization !== false) {
            return json({ error: "Current wallet ownership proof is missing, expired, or bound to another session" }, 403);
          }
          const evidence = await prepareLiveOrderEvidence({
            binding,
            secret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
            inspectRisk: mint => inspectMint(mint, env),
            fetchQuote: args => fetchJupiterQuote({
              ...args,
              apiKey: env.JUPITER_API_KEY
            })
          });
          const coordinated = await coordinatePreparedLiveOrder({
            request,
            env,
            body: { ...binding, attestation: evidence.attestation }
          });
          const coordinatedData = await coordinated.json();
          if (!coordinated.ok) {
            return json({
              error: coordinatedData.error || coordinatedData.reason || "Atomic order/budget reservation rejected"
            }, coordinated.status);
          }
          return json({
            ok: true,
            evidence,
            ...coordinatedData,
            execution: "not-authorized"
          });
        } catch (error) {
          if (error?.code === "BODY_TOO_LARGE") {
            return json({ error: "Evidence request is too large" }, 413);
          }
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
        try {
          const body = await readBoundedJsonRequest(request, 1024 * 1024);
          const result = await coordinatorRequest(env, "import", body);
          return json(result);
        } catch (error) {
          const status = error.status || 503;
          return json({ error: status === 409 ? "State is already initialized" : status === 503 ? "State storage unavailable" : "Invalid state" }, status);
        }
      }
      if (url.pathname === "/api/state" && request.method === "GET") {
        const state = await readStoredState(env);
        return json(state || cleanState(null));
      }
      if (url.pathname === "/api/state" && request.method === "PUT") {
        try {
          const body = await readBoundedJsonRequest(request, 1024 * 1024);
          const allowedKeys = new Set([
            "balance", "trades", "autoEnabled", "paused", "scannedMints",
            "deferredMints", "lastRunAt", "lastMessage", "lastScanReport", "updatedAt"
          ]);
          if (Object.keys(body).some(key => !allowedKeys.has(key))) {
            return json({ error: "State contains unsupported fields" }, 400);
          }
          const stringFields = ["lastRunAt", "lastMessage", "updatedAt"];
          for (const key of stringFields) {
            if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "string") {
              return json({ error: "Invalid " + key }, 400);
            }
          }
          const limits = { trades: 500, scannedMints: 1000, deferredMints: 1000, lastScanReport: 20 };
          for (const [key, limit] of Object.entries(limits)) {
            if (body[key] !== undefined && (!Array.isArray(body[key]) || body[key].length > limit)) {
              return json({ error: "Invalid or oversized " + key }, 400);
            }
          }
          if (body.balance !== undefined && (typeof body.balance !== "number" || !Number.isFinite(body.balance) || body.balance < 0)) {
            return json({ error: "Invalid balance" }, 400);
          }
          for (const key of ["autoEnabled", "paused"]) {
            if (body[key] !== undefined && typeof body[key] !== "boolean") {
              return json({ error: "Invalid " + key }, 400);
            }
          }
          const current = await readState(env);
          const expectedVersion = current[STATE_VERSION];
          const state = cleanState({ ...current, ...body, lastScanReport: body.lastScanReport ?? current.lastScanReport });
          if (Number.isSafeInteger(expectedVersion)) Object.defineProperty(state, STATE_VERSION, { value: expectedVersion, writable: true });
          await saveState(env, state);
          return json({ ok: true, state });
        } catch (error) {
          const status = error.status || 503;
          return json({ error: status === 409 ? "State changed; reload and retry" : status === 503 ? "State storage unavailable" : "Invalid state" }, status);
        }
      }
      if (url.pathname === "/api/automation" && request.method === "POST") {
        try {
          const body = await readBoundedJsonRequest(request, 1024);
          const allowed = new Set(["enabled", "paused"]);
          if (!Object.keys(body).length || Object.keys(body).some(key => !allowed.has(key)) ||
              Object.values(body).some(value => typeof value !== "boolean")) {
            return json({ error: "Invalid settings" }, 400);
          }
          const patch = {};
          if (body.enabled !== undefined) patch.autoEnabled = body.enabled;
          if (body.paused !== undefined) patch.paused = body.paused;
          const result = await patchPaperState(env, patch);
          return json({ ok: true, state: result.state });
        } catch (error) {
          const status = error.status || 503;
          return json({ error: status === 503 ? "Settings service unavailable" : "Invalid settings" }, status);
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
      // Give every inline script a fresh per-response nonce. The dashboard's
      // inline event-handler attributes are removed in the asset so script-src
      // can stay strict without unsafe-inline or unsafe-eval.
      const nonce = [...crypto.getRandomValues(new Uint8Array(16))]
        .map(byte => byte.toString(16).padStart(2, "0")).join("");
      const securedHtml = html.replace(
        /<script\b(?![^>]*\bsrc\s*=)([^>]*)>/gi,
        (_match, attributes) => '<script' + attributes + ' nonce="' + nonce + '">'
      );
      return new Response(securedHtml, {
        status: assetResponse.status,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache",
          "X-Solana-Smart-Bot-Build": buildId,
          "Content-Security-Policy": "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-" + nonce + "'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://solana.drpc.org https://api.mainnet-beta.solana.com https://solana-rpc.publicnode.com https://api.dexscreener.com https://api.rugcheck.xyz; font-src 'self' data:; form-action 'self'; upgrade-insecure-requests",
          "X-Frame-Options": "DENY",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "strict-origin-when-cross-origin",
          "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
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
