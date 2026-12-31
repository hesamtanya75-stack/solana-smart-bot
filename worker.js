import { STRATEGIES, readToken, matches } from "./strategy-lab.js";
const BUILD_ID = "provider-resilience-v9-chart-exits";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

// ===== Risk settings (tune these after testing) =====
const TAKE_PROFIT_PCT = 40;     // v8: was 50
const STOP_LOSS_PCT = 15;       // v8: was 20
const TRAIL_START_PCT = 30;     // v9: fallback fixed trailing (only used when no fresh chart data); was 20
const TRAIL_DROP_PCT = 15;      // v9: fallback fixed trailing; was 10
const SLIPPAGE_PCT = 3;         // simulated slippage on each side (buy and sell)
const NO_PRICE_WRITEOFF_MS = 6 * 60 * 60 * 1000; // no price for 6h => write position off (rug/delisted)
const MIN_SELL_RETURN = 0.8;    // a $5 sell quote must return at least 80% (honeypot / heavy tax check)
// ----- v7: settings changed to buy MORE coins per 24h -----
const MAX_OPEN_POSITIONS = 15;  // was 10 (balance $100 / $5 = 20 max)
const MAX_PENDING = 40;         // was 20: bigger waiting queue
const MAX_NEW_QUEUED = 20;      // was 10: new candidates accepted per cycle
const DEFAULT_INSPECT = 3;      // was 2: tokens inspected per cycle (env MAX_INSPECT overrides)
const MIN_LIQUIDITY_USD = 5000; // was 10000
const MAX_TOP10_PCT = 60;       // was 50
// ----- smarter entry filters (a filter is skipped when its data is missing) -----
const MIN_AGE_MIN = 15;         // was 30: do not buy pairs younger than 15 minutes (re-checked later, not discarded)
const MAX_H1_PUMP_PCT = 150;    // do not chase: skip if already +150% in the last hour
const MAX_H24_PUMP_PCT = 600;   // skip if already +600% in 24h
const MIN_H1_PCT = -30;         // do not catch a falling knife: skip if -30% in the last hour
const MIN_H1_BUY_SELL = 1.0;    // in the last hour buys must be >= sells x this (needs >= 20 trades)
const MIN_LIQ_TO_MCAP = 0.03;   // liquidity must be >= 3% of market cap (thin pools are easy to dump)
// ----- v9: chart-based exits (GeckoTerminal 5m candles). There is NO time-based exit: positions close only on price / chart rules. -----
const CHART_TF = ["minute", 5];           // candle size used for chart exits
const CHART_FETCH_EVERY_MS = 45 * 1000;   // per pool; protects the free API rate limit
const CHART_MAX_FETCH_PER_TICK = 3;       // max candle requests per 10 s price tick
const CHART_FRESH_MS = 3 * 60 * 1000;     // candles older than this are ignored (fixed trailing is used instead)
const CHART_MIN_PEAK_PCT = 15;            // ATR trailing only starts once the position was +15% at its peak
const CHART_ATR_MULT = 2;                 // trailing distance = 2 x ATR(14) of the 5m candles ...
const CHART_MIN_DIST_PCT = 8;             // ... but never tighter than 8% of the peak
const CHART_MAX_DIST_PCT = 25;            // ... and never wider than 25% of the peak
const CHART_MIN_PROFIT_PCT = 3;           // structure-break / volume-fade exits need at least +3% profit
const CHART_DEAD_RANGE_PCT = 1;           // "dead chart": average 5m candle range under 1% ...
const CHART_DEAD_VOL_RATIO = 0.25;        // ... and volume under 25% of the previous 30 minutes of candles
const CHART_DEAD_WINDOW_SEC = 30 * 60;    // ... or at most 1 trade-candle in the last 30 minutes of chart time
const chartCache = new Map();             // pool -> { at, candles }

const DEFAULT_STATE = {
  balance: 100,
  trades: [],
  autoEnabled: false,
  paused: false,
  scannedMints: [],
  deferredMints: [],
  pendingMints: [],
  lastRunAt: null,
  lastMessage: "بۆتی سێرڤەر ئامادەیە؛ کڕینی خۆکار ناچالاکە.",
  lastScanReport: [],
  // Bumped by /api/reset-paper so the cron run can detect a reset made while it was running.
  resetEpoch: 0,
  lastResetMode: "",
  lastResetAt: null,
  updatedAt: null
};
const RISKY_EXTENSIONS = new Set([6, 9, 12, 14, 26]);
// Keep only the provider that has recently succeeded from this Worker.
 // The two public endpoints below repeatedly returned HTTP 403 in production.
// Solana Vibe Station repeatedly returned HTTP 429; use the confirmed Alchemy provider only.
const RPCS = [];
let rpcNextAt = 0;
let rpcStartIndex = 0;
const rpcCooldowns = new Map();
let alchemyUnauthorized = false;
let rpcDiagnostics = { successes: [], errors: [] };
// Per-isolate DexScreener cache and single-flight requests prevent duplicate calls.
const dexMemoryCache = new Map();
const dexInFlight = new Map();
let dexCooldownUntil = 0;
// Exchange-style chart timeframes: [GeckoTerminal unit, aggregate].
const OHLCV_FRAMES = { "1m": ["minute", 1], "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1], "4h": ["hour", 4], "1d": ["day", 1] };
const ohlcvCache = new Map();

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
    pendingMints: Array.isArray(s.pendingMints) ? [...new Set(s.pendingMints.filter(m => typeof m === "string"))].slice(0, MAX_PENDING) : [],
    lastScanReport: Array.isArray(s.lastScanReport) ? s.lastScanReport.slice(-20) : [],
    lastScanData: s.lastScanData && typeof s.lastScanData === "object" ? s.lastScanData : null
  };
}
async function readState(env) {
  return cleanState(await env.BOT_STATE.get("bot_state", { type: "json", cacheTtl: 30 }));
}
async function saveState(env, state) {
  state.updatedAt = new Date().toISOString();
  await env.BOT_STATE.put("bot_state", JSON.stringify(state));
}
async function authorized(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer ([0-9a-f-]{36})$/i);
  if (!match || !env?.BOT_STATE) return false;
  const token = match[1];
  const session = await env.BOT_STATE.get("session:" + token, "json");
  if (!session || !Number.isFinite(Number(session.expiresAt)) || Number(session.expiresAt) <= Date.now()) {
    if (session) await env.BOT_STATE.delete("session:" + token);
    return false;
  }
  return true;
}
async function rpc(method, params, env) {
  const errors = [];
  const endpoints = [];
  const alchemyConfig = String(env?.ALCHEMY_API_KEY || "").trim();
  if (alchemyConfig && !alchemyUnauthorized) {
    const alchemyUrl = /^https:\/\//i.test(alchemyConfig)
      ? alchemyConfig.replace(/\/+$/, "")
      : "https://solana-mainnet.g.alchemy.com/v2/" + alchemyConfig;
    let validAlchemyUrl = false;
    try {
      const parsed = new URL(alchemyUrl);
      validAlchemyUrl = parsed.protocol === "https:" &&
        parsed.hostname === "solana-mainnet.g.alchemy.com" &&
        parsed.pathname.startsWith("/v2/");
    } catch {}
    if (validAlchemyUrl) {
      endpoints.push({ url: alchemyUrl, label: "Alchemy Solana RPC" });
    } else {
      errors.push("Alchemy configuration invalid: use the Solana Mainnet API key or its HTTPS endpoint");
    }
  }
  for (const fallback of RPCS) {
    endpoints.push({
      url: fallback,
      label: fallback.includes("solanavibestation")
        ? "Solana Vibe Station"
        : new URL(fallback).hostname
    });
  }

  if (!endpoints.length) throw new Error("No Solana RPC providers configured");
  // Round-robin the first provider; skip temporarily blocked providers and
  // continue to the next one without repeatedly hitting the same 403/429 host.
  const startAt = rpcStartIndex % endpoints.length;
  rpcStartIndex = (rpcStartIndex + 1) % endpoints.length;
  const ordered = endpoints.slice(startAt).concat(endpoints.slice(0, startAt));
  let attempted = 0;
  for (const endpoint of ordered) {
    const cooldownUntil = rpcCooldowns.get(endpoint.label) || 0;
    if (cooldownUntil > Date.now()) {
      errors.push(endpoint.label + ": temporarily cooling down (" +
        Math.ceil((cooldownUntil - Date.now()) / 1000) + "s)");
      continue;
    }
    attempted++;
    try {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(4000)
      });
      if (!response.ok) {
        const status = response.status;
        let cooldownMs = 0;
        if (status === 401 && endpoint.label === "Alchemy Solana RPC") {
          alchemyUnauthorized = true;
          cooldownMs = 10 * 60 * 1000;
        } else if (status === 403) {
          cooldownMs = 5 * 60 * 1000;
        } else if (status === 429) {
          const retry = Number(response.headers.get("Retry-After") || 0);
          cooldownMs = Math.min(10 * 60 * 1000,
            Math.max(30 * 1000, Number.isFinite(retry) && retry > 0 ? retry * 1000 : 60 * 1000));
        } else if (status >= 500) {
          cooldownMs = 15 * 1000;
        }
        if (cooldownMs) rpcCooldowns.set(endpoint.label, Date.now() + cooldownMs);
        throw new Error("HTTP " + status);
      }
      const data = await response.json();
      if (data.error) throw new Error(data.error.message || "RPC error");
      rpcCooldowns.delete(endpoint.label);
      rpcDiagnostics.successes.push(endpoint.label);
      return data.result;
    } catch (error) {
      const message = String(error?.message || error);
      if (/timeout|abort/i.test(message)) {
        rpcCooldowns.set(endpoint.label, Date.now() + 10 * 1000);
      }
      errors.push(endpoint.label + ": " + message);
      rpcDiagnostics.errors.push(endpoint.label + ": " + message);
    }
  }
  if (!attempted) {
    throw new Error("هەموو سێرڤەرەکانی RPC کاتی پشوویانە؛ دوای چەند چرکەیەک دووبارە هەوڵ بدە.");
  }
  throw new Error("Solana RPC providers failed — " + errors.join(" | "));
}

async function rpcBatch(calls, env) {
  // Use independent JSON-RPC requests concurrently (not a batch payload).
  // Each call rotates providers independently and fails over on 403/429/timeouts.
  return Promise.all(calls.map(call => rpc(call.method, call.params, env)));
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
        await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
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

// Single-attempt JSON GET with custom headers (used for the Jupiter sell quote).
async function getJsonWithHeaders(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}

async function readProviderCooldown(env, name) {
  try {
    const item = await env?.BOT_STATE?.get("provider_cooldown:" + name, "json");
    return Number(item?.until || 0);
  } catch {
    return 0;
  }
}
async function writeProviderCooldown(env, name, until) {
  const ttl = Math.max(60, Math.ceil((until - Date.now()) / 1000));
  try {
    await env?.BOT_STATE?.put("provider_cooldown:" + name, JSON.stringify({ until }), {
      expirationTtl: ttl
    });
  } catch (error) {
    console.warn("Could not persist provider cooldown", name, String(error?.message || error));
  }
}
async function readDexCache(url, env, useKv = true) {
  const memory = dexMemoryCache.get(url) || null;
  if (memory) return memory;
  if (!useKv) return null;
  try {
    const key = "provider_cache:dex:" + await hashText(url);
    const stored = await env?.BOT_STATE?.get(key, "json");
    if (stored?.data && Number.isFinite(Number(stored.savedAt))) {
      dexMemoryCache.set(url, stored);
      return stored;
    }
  } catch (error) {
    console.warn("DexScreener cache read failed", String(error?.message || error));
  }
  return null;
}
async function getDexJson(url, env, ttlSeconds = 30) {
  // Reuse fresh isolate/KV results, share in-flight requests, and honor
  // provider-wide cooldowns across separate Cloudflare Worker isolates.
  const now = Date.now();
  const useKv = ttlSeconds >= 30;
  const cached = await readDexCache(url, env, useKv);
  if (cached && now - cached.savedAt < ttlSeconds * 1000) return cached.data;
  const storedCooldown = useKv ? await readProviderCooldown(env, "dexscreener") : 0;
  dexCooldownUntil = Math.max(dexCooldownUntil, storedCooldown);
  if (dexCooldownUntil > now) {
    if (cached?.data && ttlSeconds >= 30) return cached.data;
    throw new Error("DexScreener cooldown active; retry in " +
      Math.ceil((dexCooldownUntil - now) / 1000) + "s");
  }
  const inFlight = dexInFlight.get(url);
  if (inFlight) return inFlight;
  const request = (async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (response.status === 429) {
        const retryHeader = response.headers.get("Retry-After");
        const seconds = Number(retryHeader);
        const retryAfterMs = Number.isFinite(seconds) && seconds > 0
          ? seconds * 1000
          : Math.max(0, Date.parse(retryHeader || "") - Date.now());
        const cooldownMs = Math.min(15 * 60 * 1000, Math.max(60 * 1000, retryAfterMs));
        dexCooldownUntil = Date.now() + cooldownMs;
        await writeProviderCooldown(env, "dexscreener", dexCooldownUntil);
        if (cached?.data && ttlSeconds >= 30) return cached.data;
        throw new Error("api.dexscreener.com HTTP 429; cooldown " + Math.ceil(cooldownMs / 1000) + "s");
      }
      if (!response.ok) throw new Error("api.dexscreener.com HTTP " + response.status);
      const data = await response.json();
      const cacheEntry = { savedAt: Date.now(), data };
      dexMemoryCache.set(url, cacheEntry);
      while (dexMemoryCache.size > 100) dexMemoryCache.delete(dexMemoryCache.keys().next().value);
      if (useKv) try {
        await env?.BOT_STATE?.put("provider_cache:dex:" + await hashText(url),
          JSON.stringify(cacheEntry), { expirationTtl: 300 });
      } catch (error) {
        console.warn("DexScreener cache write failed", String(error?.message || error));
      }
      if (storedCooldown > 0) await env?.BOT_STATE?.delete("provider_cooldown:dexscreener").catch(() => {});
      dexCooldownUntil = 0;
      return data;
    } finally {
      dexInFlight.delete(url);
    }
  })();
  dexInFlight.set(url, request);
  return request;
}

let geckoDiscoveryCache = { savedAt: 0, data: null };
let jupiterDiscoveryCache = { savedAt: 0, data: null };
// Short-lived per-isolate cache for Jupiter token market fallback.
const jupiterMarketCache = new Map();
let jupiterNextAt = 0;

async function getLatestSolanaProfiles(env) {
  const errors = [];
  const sources = [];

  // Query independent discovery feeds together. A healthy DexScreener response
  // must not hide newer pools or recent tokens available from other providers.
  const [dexResult, geckoResult, jupiterResult] = await Promise.allSettled([
    (async () => {
      const profiles = await getDexJson(
        "https://api.dexscreener.com/token-profiles/latest/v1", env, 60
      );
      if (!Array.isArray(profiles)) throw new Error("invalid profile response");
      return profiles.filter(item => item?.chainId === "solana" && item?.tokenAddress)
        .map(item => ({
          chainId: "solana",
          tokenAddress: String(item.tokenAddress),
          description: item.description || item.header || item.url || "Solana token",
          url: item.url || null
        }));
    })(),
    (async () => {
      const cached = geckoDiscoveryCache;
      if (cached.data && Date.now() - cached.savedAt < 60 * 1000) return cached.data;
      const stored = await env?.BOT_STATE?.get("provider_cache:gecko_discovery", "json");
      if (stored?.data && Date.now() - Number(stored.savedAt || 0) < 5 * 60 * 1000) {
        geckoDiscoveryCache = stored;
        return stored.data;
      }
      const geckoCooldown = await readProviderCooldown(env, "geckoterminal");
      if (geckoCooldown > Date.now()) {
        if (stored?.data) return stored.data;
        throw new Error("HTTP 429 cooldown; retry in " + Math.ceil((geckoCooldown - Date.now()) / 1000) + "s");
      }
      const response = await fetch(
        "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token,quote_token",
        {
          headers: { "Accept": "application/json;version=20230302" },
          signal: AbortSignal.timeout(12000)
        }
      );
      if (response.status === 429) {
        // v7: shorter backoff (10 min, doubling up to 1 hour) so this source comes back sooner.
        const cooldownKey = "provider_cooldown:geckoterminal";
        const previous = await env?.BOT_STATE?.get(cooldownKey, "json").catch(() => null);
        const failures = Math.max(0, Number(previous?.failures) || 0) + 1;
        const cooldownMs = Math.min(60 * 60 * 1000,
          10 * 60 * 1000 * Math.pow(2, Math.min(failures - 1, 3)));
        const until = Date.now() + cooldownMs;
        const ttl = Math.max(60, Math.ceil(cooldownMs / 1000));
        await env?.BOT_STATE?.put(cooldownKey, JSON.stringify({ until, failures }), {
          expirationTtl: ttl
        });
        throw new Error("HTTP 429; cooldown " + Math.ceil(cooldownMs / 1000) + "s");
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      const payload = await response.json();
      const included = new Map((payload.included || []).map(item => [item.id, item]));
      const profiles = (payload.data || []).map(pool => {
        const tokenId = pool.relationships?.base_token?.data?.id;
        const token = tokenId ? included.get(tokenId) : null;
        const attrs = token?.attributes || {};
        const mint = String(attrs.address || (tokenId || "").replace(/^solana_/, ""));
        if (!mint) return null;
        return {
          chainId: "solana",
          tokenAddress: mint,
          description: [attrs.name, attrs.symbol].filter(Boolean).join(" ") || "New Solana pool",
          url: "https://www.geckoterminal.com/solana/pools/" + encodeURIComponent(pool.attributes?.address || "")
        };
      }).filter(item => item && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(item.tokenAddress));
      const unique = [...new Map(profiles.map(item => [item.tokenAddress, item])).values()];
      if (!unique.length) throw new Error("returned no usable Solana tokens");
      geckoDiscoveryCache = { savedAt: Date.now(), data: unique };
      await env?.BOT_STATE?.put("provider_cache:gecko_discovery",
        JSON.stringify(geckoDiscoveryCache), { expirationTtl: 300 }).catch(() => {});
      await env?.BOT_STATE?.delete("provider_cooldown:geckoterminal").catch(() => {});
      return unique;
    })(),
    (async () => {
      const cached = jupiterDiscoveryCache;
      if (cached.data && Date.now() - cached.savedAt < 60 * 1000) return cached.data;
      const response = await fetch("https://api.jup.ag/tokens/v2/recent", {
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const payload = await response.json();
      let rows = Array.isArray(payload) ? payload : (payload.tokens || payload.data || []);
      // Older, established tokens (top organic activity in 24h) are added after the newest ones.
      try {
        const extra = await fetch("https://api.jup.ag/tokens/v2/toporganicscore/24h?limit=50", {
          headers: Object.assign({ "Accept": "application/json" },
            env?.JUPITER_API_KEY ? { "x-api-key": String(env.JUPITER_API_KEY).trim() } : {}),
          signal: AbortSignal.timeout(12000)
        });
        if (extra.ok) {
          const p2 = await extra.json();
          rows = rows.concat(Array.isArray(p2) ? p2 : (p2.tokens || p2.data || []));
        }
      } catch {}
      const profiles = rows.map(token => {
        const mint = String(token.id || token.address || token.mint || "");
        if (!mint) return null;
        return {
          chainId: "solana",
          tokenAddress: mint,
          description: [token.name, token.symbol].filter(Boolean).join(" ") || "Recent Solana token",
          url: "https://jup.ag/tokens/" + encodeURIComponent(mint)
        };
      }).filter(item => item && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(item.tokenAddress));
      const unique = [...new Map(profiles.map(item => [item.tokenAddress, item])).values()];
      if (!unique.length) throw new Error("returned no usable Solana tokens");
      jupiterDiscoveryCache = { savedAt: Date.now(), data: unique };
      return unique;
    })()
  ]);

  for (const [name, result] of [
    ["DexScreener", dexResult],
    ["GeckoTerminal", geckoResult],
    ["Jupiter", jupiterResult]
  ]) {
    if (result.status === "fulfilled") {
      if (result.value.length) sources.push(result.value);
      else errors.push(name + ": no Solana candidates");
    } else {
      errors.push(name + ": " + String(result.reason?.message || result.reason));
    }
  }

  if (!sources.length) {
    throw new Error("نەتوانرا کۆینی نوێ بدۆزرێتەوە: " + errors.join("; "));
  }

  const sourceDiagnostics = [
    { name: "DexScreener", candidates: dexResult.status === "fulfilled" ? dexResult.value.length : 0, ok: dexResult.status === "fulfilled" },
    { name: "GeckoTerminal", candidates: geckoResult.status === "fulfilled" ? geckoResult.value.length : 0, ok: geckoResult.status === "fulfilled" },
    { name: "Jupiter", candidates: jupiterResult.status === "fulfilled" ? jupiterResult.value.length : 0, ok: jupiterResult.status === "fulfilled" }
  ];
  // Round-robin the feeds so one provider cannot occupy the entire queue.
  const merged = [];
  const seen = new Set();
  const maxLength = Math.max(...sources.map(source => source.length));
  for (let index = 0; index < maxLength; index++) {
    for (const source of sources) {
      const item = source[index];
      const mint = String(item?.tokenAddress || "");
      if (!mint || seen.has(mint)) continue;
      seen.add(mint);
      merged.push(item);
    }
  }
  merged.discoveryDiagnostics = { sources: sourceDiagnostics, errors, totalCandidates: merged.length };
  return merged;
}
function mintDetails(account) {
  const value = account?.value;
  if (!value) throw new Error("Mint account unavailable");
  let mintAuthority = null, freezeAuthority = null, extensions = [];
  const parsed = value.data?.parsed?.info;
  if (parsed) {
    // Null means the authority was explicitly revoked. Missing or malformed
    // fields remain unknown and must never be treated as safe.
    mintAuthority = parsed.mintAuthority === null ? false :
      typeof parsed.mintAuthority === "string" ? true : null;
    freezeAuthority = parsed.freezeAuthority === null ? false :
      typeof parsed.freezeAuthority === "string" ? true : null;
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
async function getJupiterMarketForMint(mint, env) {
  const cached = jupiterMarketCache.get(mint);
  if (cached && Date.now() - cached.savedAt < 60 * 1000) return cached.market;
  const waitMs = Math.max(0, jupiterNextAt - Date.now());
  jupiterNextAt = Date.now() + 2100;
  if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
  const headers = { "Accept": "application/json" };
  if (env?.JUPITER_API_KEY) headers["x-api-key"] = String(env.JUPITER_API_KEY).trim();
  const response = await fetch(
    "https://api.jup.ag/tokens/v2/search?query=" + encodeURIComponent(mint),
    { headers, signal: AbortSignal.timeout(12000) }
  );
  if (!response.ok) throw new Error("Jupiter Token API HTTP " + response.status);
  const payload = await response.json();
  const token = (Array.isArray(payload) ? payload : []).find(item => item?.id === mint);
  if (!token) throw new Error("Jupiter returned no exact match for this mint");
  const stats = token.stats24h || {};
  const volume24h = Number(stats.buyVolume || 0) + Number(stats.sellVolume || 0);
  const market = {
    chainId: "solana",
    dexId: "jupiter-token-api",
    url: "https://jup.ag/tokens/" + encodeURIComponent(mint),
    baseToken: { address: mint, name: token.name || "Unknown token", symbol: token.symbol || "" },
    imageUrl: token.icon || token.logoURI || null,
    quoteToken: { address: "", name: "USD", symbol: "USD" },
    priceUsd: Number(token.usdPrice || 0) > 0 ? String(token.usdPrice) : null,
    priceChange: { h24: Number(stats.priceChange || 0) },
    volume: { h24: volume24h },
    liquidity: { usd: Number(token.liquidity || 0) },
    txns: { h24: { buys: Number(stats.numBuys || 0), sells: Number(stats.numSells || 0) } },
    mcap: Number(token.mcap || 0),
    fdv: Number(token.fdv || 0),
    isVerified: token.isVerified === true,
    organicScore: Number(token.organicScore || 0),
    audit: token.audit || null
  };
  jupiterMarketCache.set(mint, { savedAt: Date.now(), market });
  while (jupiterMarketCache.size > 100) {
    jupiterMarketCache.delete(jupiterMarketCache.keys().next().value);
  }
  return market;
}

async function enrichIncompleteMarketWithJupiter(mint, market, env) {
  const currentPrice = Number(market?.priceUsd || 0);
  const currentVolume = Number(market?.volume?.h24 || 0);
  const currentBuys = Number(market?.txns?.h24?.buys || 0);
  const currentSells = Number(market?.txns?.h24?.sells || 0);
  const existingImage = market?.imageUrl || market?.info?.imageUrl || null;
  const existingName = String(market?.baseToken?.name || "").trim();
  const existingSymbol = String(market?.baseToken?.symbol || "").trim();
  const hasIdentity = existingName && existingName.toLowerCase() !== "unknown token" && existingSymbol;
  const hasCoreMarket = currentPrice > 0 &&
    (currentVolume > 0 || currentBuys + currentSells === 0);
  // Require exact-mint identity (name, symbol and logo) before skipping Jupiter.
  // This prevents a quote-side token's name/logo being shown for the scanned mint.
  if (hasCoreMarket && hasIdentity && existingImage) return market;
  const jupiter = await getJupiterMarketForMint(mint, env);
  return {
    ...market,
    baseToken: {
      ...(market?.baseToken || {}),
      address: mint,
      name: hasIdentity ? market.baseToken.name : (jupiter.baseToken?.name || "Unknown token"),
      symbol: existingSymbol || jupiter.baseToken?.symbol || ""
    },
    priceUsd: currentPrice > 0 ? market.priceUsd : jupiter.priceUsd,
    priceChange: market.priceChange || jupiter.priceChange,
    volume: { h24: currentVolume > 0 ? currentVolume : jupiter.volume.h24 },
    liquidity: { usd: Number(market?.liquidity?.usd || 0) > 0 ? market.liquidity.usd : jupiter.liquidity.usd },
    txns: { h24: {
      buys: currentBuys > 0 ? currentBuys : jupiter.txns.h24.buys,
      sells: currentSells > 0 ? currentSells : jupiter.txns.h24.sells
    } },
    jupiterAudit: jupiter.audit,
    jupiterOrganicScore: jupiter.organicScore,
    jupiterVerified: jupiter.isVerified,
    imageUrl: existingImage || jupiter.imageUrl || null
  };
}

async function getMarketForMint(mint, env) {
  let dexError = null;
  try {
    const dex = await getDexJson(
      "https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), env, 90
    );
    // DexScreener priceUsd and info.imageUrl describe the BASE token.
    // Never select a pair where the requested mint is only the quote token,
    // otherwise the UI can display the wrong coin name, symbol or logo.
    const market = (dex.pairs || []).filter(p => p.chainId === "solana" &&
      p.baseToken?.address === mint)
      .sort((a,b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
    if (market) return await enrichIncompleteMarketWithJupiter(mint, market, env);
    dexError = new Error("DexScreener returned no Solana market pair");
  } catch (error) {
    dexError = error;
  }

  // Independent market-data fallback for tokens when DexScreener is throttled.
  try {
    const geckoCooldown = await readProviderCooldown(env, "geckoterminal");
    if (geckoCooldown > Date.now()) {
      throw new Error("GeckoTerminal cooldown active; retry in " +
        Math.ceil((geckoCooldown - Date.now()) / 1000) + "s");
    }
    const response = await fetch(
      "https://api.geckoterminal.com/api/v2/networks/solana/tokens/" +
        encodeURIComponent(mint) + "/pools?include=base_token,quote_token",
      {
        headers: { "Accept": "application/json;version=20230302" },
        signal: AbortSignal.timeout(12000)
      }
    );
    if (response.status === 429) {
      const until = Date.now() + 10 * 60 * 1000;
      await writeProviderCooldown(env, "geckoterminal", until);
      throw new Error("GeckoTerminal HTTP 429; cooldown 600s");
    }
    if (!response.ok) throw new Error("GeckoTerminal HTTP " + response.status);
    const payload = await response.json();
    const included = new Map((payload.included || []).map(item => [item.id, item]));
    const pools = (payload.data || []).map(pool => {
      const attrs = pool.attributes || {};
      const baseId = pool.relationships?.base_token?.data?.id;
      const quoteId = pool.relationships?.quote_token?.data?.id;
      const base = included.get(baseId)?.attributes || {};
      const quote = included.get(quoteId)?.attributes || {};
      const isBase = String(base.address || baseId?.replace(/^solana_/, "")) === mint;
      if (!isBase) return null;
      const tx = attrs.transactions?.h24 || {};
      const buys = Number(tx.buys || tx.buys_count || 0);
      const sells = Number(tx.sells || tx.sells_count || 0);
      return {
        chainId: "solana",
        dexId: "geckoterminal",
        url: "https://www.geckoterminal.com/solana/pools/" + encodeURIComponent(attrs.address || ""),
        pairAddress: attrs.address || null,
        baseToken: { address: mint, name: base.name || "Unknown token", symbol: base.symbol || "" },
        imageUrl: base.image_url || base.imageUrl || null,
        quoteToken: { address: quote.address || "", name: quote.name || "", symbol: quote.symbol || "" },
        priceUsd: attrs.base_token_price_usd || attrs.token_price_usd || null,
        priceChange: { h24: Number(attrs.price_change_percentage?.h24 || 0) },
        volume: { h24: Number(attrs.volume_usd?.h24 || 0) },
        liquidity: { usd: Number(attrs.reserve_in_usd || 0) },
        txns: { h24: { buys, sells } }
      };
    }).filter(Boolean).sort((a,b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0));
    if (!pools.length) throw new Error("No GeckoTerminal pool found for this mint");
    return await enrichIncompleteMarketWithJupiter(mint, pools[0], env);
  } catch (geckoError) {
    // Third independent source: Jupiter Token API.
    try {
      return await getJupiterMarketForMint(mint, env);
    } catch (jupiterError) {
      throw new Error("DexScreener: " + String(dexError?.message || dexError) +
        "; GeckoTerminal: " + String(geckoError?.message || geckoError) +
        "; Jupiter: " + String(jupiterError?.message || jupiterError));
    }
  }
}

// When the backup price source has no age / 1h data, take it from the Jupiter list entry the
// coin came from. The checks themselves are the same, and missing data still means no buy.
function fillFromJupiter(market, hint) {
  if (!hint) return market;
  const filled = { ...market };
  const created = Date.parse(hint.firstPool?.createdAt || "");
  if (!filled.pairCreatedAt && Number.isFinite(created)) filled.pairCreatedAt = created;
  const h1 = hint.stats1h;
  if (filled.priceChange?.h1 == null && typeof h1?.priceChange === "number") filled.priceChange = { ...filled.priceChange, h1: h1.priceChange };
  if (!filled.txns?.h1 && typeof h1?.numBuys === "number" && typeof h1?.numSells === "number") filled.txns = { ...filled.txns, h1: { buys: h1.numBuys, sells: h1.numSells } };
  if (!filled.pairAddress) filled.pairAddress = hint.graduatedPool || hint.firstPool?.id || "";
  return filled;
}

// Every price source is rate limited at times. A coin from the Jupiter list already carries
// price, liquidity and volume, so that entry stands in (paper bot only: it alone passes a hint).
function marketFromJupiter(mint, hint) {
  const s = hint.stats24h || {};
  return {
    chainId: "solana", dexId: "jupiter-list", url: "https://jup.ag/tokens/" + encodeURIComponent(mint),
    baseToken: { address: mint, name: hint.name || "Unknown token", symbol: hint.symbol || "" },
    imageUrl: hint.icon || null,
    priceUsd: Number(hint.usdPrice) > 0 ? String(hint.usdPrice) : null,
    priceChange: { h24: Number(s.priceChange || 0) },
    volume: { h24: Number(s.buyVolume || 0) + Number(s.sellVolume || 0) },
    liquidity: { usd: Number(hint.liquidity || 0) },
    txns: { h24: { buys: Number(s.numBuys || 0), sells: Number(s.numSells || 0) } },
    mcap: Number(hint.mcap || 0), fdv: Number(hint.fdv || 0), audit: hint.audit || null
  };
}

async function inspectMint(mint, env, hint) {
  let found;
  try {
    found = await getMarketForMint(mint, env);
  } catch (error) {
    if (!hint) throw error;
    found = marketFromJupiter(mint, hint);
  }
  const market = fillFromJupiter(found, hint);

  // RugCheck is an independent safety signal: its outage must not abort
  // the scan. RPC holder/mint data is still mandatory and fails closed.
  const [rugResult, rugSummaryResult, rpcResult] = await Promise.allSettled([
    getJson("https://api.rugcheck.xyz/v1/tokens/" + encodeURIComponent(mint) + "/report"),
    getJson("https://api.rugcheck.xyz/v1/tokens/" + encodeURIComponent(mint) + "/report/summary"),
    rpcBatch([
      { method: "getAccountInfo", params: [mint, { encoding: "base64", commitment: "confirmed" }] },
      { method: "getTokenLargestAccounts", params: [mint, { commitment: "confirmed" }] },
      { method: "getTokenSupply", params: [mint, { commitment: "confirmed" }] }
    ], env)
  ]);
  const fullRug = rugResult.status === "fulfilled" ? rugResult.value : null;
  const rugSummary = rugSummaryResult.status === "fulfilled" ? rugSummaryResult.value : null;
  const rug = fullRug ? {
    ...fullRug,
    score: fullRug.score ?? rugSummary?.score,
    risks: Array.isArray(fullRug.risks) ? fullRug.risks : rugSummary?.risks,
    lpLockedPct: rugSummary?.lpLockedPct
  } : (rugSummary ? rugSummary : null);
  if (rugResult.status === "rejected" || rugSummaryResult.status === "rejected") {
    console.warn("RugCheck unavailable; token remains ineligible for paper buy", {
      mint,
      error: [
        rugResult.status === "rejected" ? "full report: " + String(rugResult.reason?.message || rugResult.reason) : "",
        rugSummaryResult.status === "rejected" ? "summary: " + String(rugSummaryResult.reason?.message || rugSummaryResult.reason) : ""
      ].filter(Boolean).join("; ")
    });
  }
  if (rpcResult.status !== "fulfilled") {
    throw rpcResult.reason instanceof Error ? rpcResult.reason : new Error(String(rpcResult.reason || "Solana RPC inspection failed"));
  }
  const rpcResults = rpcResult.value;
  const [account, largest, supply] = rpcResults;
  const details = mintDetails(account);
  const supplyAmount = Number(supply?.value?.amount || 0);
  const largestAccounts = (largest?.value || []).slice(0, 20);
  if (!largestAccounts.length || !supplyAmount) throw new Error("Holder data unavailable");
  // getTokenLargestAccounts returns only the 20 largest token accounts, not a
  // complete wallet-holder list. Aggregate these accounts by wallet owner and
  // conservatively assign ALL unobserved supply to the largest wallet / top 10.
  const accountDetails = await rpc(
    "getMultipleAccounts",
    [largestAccounts.map(account => account.address), { encoding: "jsonParsed", commitment: "confirmed" }],
    env
  );
  if (!Array.isArray(accountDetails?.value) || accountDetails.value.length !== largestAccounts.length) {
    throw new Error("Incomplete holder account details");
  }
  const ownerBalances = new Map();
  let sampledAmount = 0;
  for (let i = 0; i < largestAccounts.length; i++) {
    const account = accountDetails.value[i];
    const info = account?.data?.parsed?.info;
    const owner = info?.owner;
    const rawAmount = info?.tokenAmount?.amount;
    const amount = Number(rawAmount);
    if (!owner || rawAmount == null || !Number.isFinite(amount) || amount < 0) {
      throw new Error("Holder owner or token balance is missing; concentration check is inconclusive");
    }
    sampledAmount += amount;
    ownerBalances.set(owner, (ownerBalances.get(owner) || 0) + amount);
  }
  if (!ownerBalances.size || sampledAmount > supplyAmount * 1.001) {
    throw new Error("Holder sample does not match token supply");
  }
  const ownerPercentages = [...ownerBalances.values()]
    .map(amount => amount / supplyAmount * 100)
    .sort((a, b) => b - a);
  const holderCoveragePct = Math.min(100, sampledAmount / supplyAmount * 100);
  const unobservedPct = Math.max(0, 100 - holderCoveragePct);
  const largestObservedPct = ownerPercentages[0] || 0;
  const topTenObservedPct = ownerPercentages.slice(0, 10).reduce((a, b) => a + b, 0);
  // Upper bounds prevent unobserved accounts from making concentration look safer.
  // Every unobserved token account is smaller than the 20th observed one, so the largest holder is
  // always observed. Allow only a small safety margin for owners that split their balance.
  const holderMarginPct = Math.min(unobservedPct, 5);
  const largestPct = Math.min(100, largestObservedPct + holderMarginPct);
  const topTenPct = Math.min(100, topTenObservedPct + holderMarginPct);
  const liquidity = Number(market.liquidity?.usd || 0);
  const volume = Number(market.volume?.h24 || 0);
  const sells = Number(market.txns?.h24?.sells || 0);
  const reasons = [];
  if (liquidity < MIN_LIQUIDITY_USD) reasons.push("Liquidity below $" + MIN_LIQUIDITY_USD.toLocaleString("en-US"));
  if (volume < 1000) reasons.push("24h volume below $1,000");
  if (sells <= 0) reasons.push("No 24h sells");
  if (sells > Number(market.txns?.h24?.buys || 0) * 3) reasons.push("24h sells exceed 3x buys");
  if (details.mintAuthority !== false || details.freezeAuthority !== false) reasons.push("Mint/Freeze authority not confirmed inactive");
  if (largestPct > 30) reasons.push("Largest holder above 30% (observed + 5% safety margin)");
  if (topTenPct > MAX_TOP10_PCT) reasons.push("Top-10 holders above " + MAX_TOP10_PCT + "% (observed + 5% safety margin)");
  if (!rug || rug.score == null || Number(rug.score) > 2500) reasons.push("RugCheck unavailable or score above 2500");

  // Additional fail-closed checks from RugCheck's structured report.
  // Missing LP-lock data is unknown, never treated as locked/safe.
  const lpLockedPct = Number(rug?.lpLockedPct);
  if (!Number.isFinite(lpLockedPct)) {
    reasons.push("LP lock status unavailable");
  } else if (lpLockedPct < 80) {
    reasons.push("Less than 80% of liquidity is locked (" + lpLockedPct.toFixed(2) + "%)");
  }

  const rugRisks = Array.isArray(rug?.risks) ? rug.risks : [];
  const severeRugRisks = rugRisks.filter(item =>
    ["danger", "critical"].includes(String(item?.level || "").toLowerCase())
  );
  for (const risk of severeRugRisks) {
    const label = String(risk?.name || risk?.description || "Unspecified severe RugCheck risk");
    reasons.push("RugCheck severe risk: " + label.slice(0, 120));
  }

  const riskText = rugRisks.map(item =>
    String(item?.name || "") + " " + String(item?.description || "")
  ).join(" ");
  // FIX: single backslashes (\s) so multi-word warnings are really detected.
  if (/honeypot|high\s*tax|transfer\s*tax|blacklist|transfer\s*hook|permanent\s*delegate|rug\s*pull|fake\s*token/i.test(riskText)) {
    reasons.push("RugCheck detected a honeypot, transfer restriction, or token-control warning");
  }
  if (rug?.tokenMeta?.mutable === true) {
    reasons.push("Token metadata is mutable");
  }

  if (details.extensions.some(type => RISKY_EXTENSIONS.has(type))) reasons.push("Risky Token-2022 extension detected");
  const price = Number(market.priceUsd || 0);
  if (!(price > 0)) reasons.push("Price unavailable");

  // Smarter entry filters (momentum / chasing / thin liquidity).
  const ageMin = market.pairCreatedAt ? (Date.now() - Number(market.pairCreatedAt)) / 60000 : NaN;
  // Fail closed: the backup price sources have no age / 1h data, so the checks below would be skipped silently.
  if (!Number.isFinite(ageMin) || market.priceChange?.h1 == null || !market.txns?.h1) {
    reasons.push("Pair age or 1h data missing (momentum checks cannot run)");
  }
  if (Number.isFinite(ageMin) && ageMin < MIN_AGE_MIN) {
    reasons.push("Pair younger than " + MIN_AGE_MIN + " min (too early)");
  }
  const h1chg = Number(market.priceChange?.h1);
  if (Number.isFinite(h1chg) && market.priceChange?.h1 != null) {
    if (h1chg > MAX_H1_PUMP_PCT) reasons.push("Already pumped +" + h1chg.toFixed(0) + "% in 1h (chasing)");
    if (h1chg < MIN_H1_PCT) reasons.push("Falling " + h1chg.toFixed(0) + "% in 1h (falling knife)");
  }
  const h24chg = Number(market.priceChange?.h24);
  if (Number.isFinite(h24chg) && market.priceChange?.h24 != null && h24chg > MAX_H24_PUMP_PCT) {
    reasons.push("Already pumped +" + h24chg.toFixed(0) + "% in 24h (chasing)");
  }
  const b1 = Number(market.txns?.h1?.buys), s1 = Number(market.txns?.h1?.sells);
  if (market.txns?.h1 && Number.isFinite(b1) && Number.isFinite(s1) && b1 + s1 >= 20 && b1 < s1 * MIN_H1_BUY_SELL) {
    reasons.push("Negative 1h momentum (sells exceed buys)");
  }
  const mcapUsd = Number(market.marketCap || market.fdv || 0);
  if (mcapUsd > 0 && liquidity / mcapUsd < MIN_LIQ_TO_MCAP) {
    reasons.push("Liquidity under " + Math.round(MIN_LIQ_TO_MCAP * 100) + "% of market cap (thin pool)");
  }

  // Honeypot / heavy-tax check: ask Jupiter what a $5 SELL of this token would
  // return in USDC. No route, or a return far below $5, means we do not buy.
  // Fails closed. Only runs when everything else passed (saves API calls).
  if (price > 0 && reasons.length === 0) {
    try {
      const decimals = Number(supply?.value?.decimals);
      const rawIn = Math.floor((5 / price) * Math.pow(10, decimals));
      if (!Number.isFinite(decimals) || !Number.isFinite(rawIn) || rawIn <= 0) throw new Error("bad amount");
      const quoteHeaders = { "Accept": "application/json" };
      if (env?.JUPITER_API_KEY) quoteHeaders["x-api-key"] = String(env.JUPITER_API_KEY).trim();
      const quoteBase = env?.JUPITER_API_KEY
        ? "https://api.jup.ag/swap/v1"
        : "https://lite-api.jup.ag/swap/v1"; // same keyless endpoint the dashboard already uses
      const quote = await getJsonWithHeaders(
        quoteBase + "/quote?inputMint=" + encodeURIComponent(mint) +
        "&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=" +
        String(BigInt(rawIn)) + "&slippageBps=300",
        quoteHeaders
      );
      const outUsd = Number(quote?.outAmount) / 1e6;
      if (!(outUsd >= 5 * MIN_SELL_RETURN)) {
        reasons.push("Sell quote returns under " + Math.round(MIN_SELL_RETURN * 100) + "% of $5 (possible honeypot or heavy tax)");
      }
    } catch (e) {
      reasons.push("Sell route check failed: " + String(e?.message || e).slice(0, 80));
    }
  }
  return {
    ok: reasons.length === 0, reasons, price, market, rugScore: rug?.score,
    largestPct, largestObservedPct, topTenPct, topTenObservedPct,
    holderCoveragePct, unobservedPct, top: ownerPercentages.slice(0, 5),
    mintAuthority: details.mintAuthority, freezeAuthority: details.freezeAuthority,
    holderAccountsChecked: ownerBalances.size, holderTokenAccountsChecked: largestAccounts.length
  };
}
function entryFeatures(r) {
  const m = r?.market || {};
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  return {
    liq: num(m.liquidity?.usd), vol24: num(m.volume?.h24),
    ageMin: m.pairCreatedAt ? Math.round((Date.now() - Number(m.pairCreatedAt)) / 60000) : null,
    h1: m.priceChange?.h1 != null ? num(m.priceChange.h1) : null,
    buys1h: m.txns?.h1 ? num(m.txns.h1.buys) : null, sells1h: m.txns?.h1 ? num(m.txns.h1.sells) : null,
    rug: num(r?.rugScore), top1: num(r?.largestPct) != null ? Math.round(r.largestPct) : null,
    top10: num(r?.topTenPct) != null ? Math.round(r.topTenPct) : null
  };
}

// ---------- v9: chart helpers ----------
async function getChartCandles(pool, env, allowFetch) {
  const hit = chartCache.get(pool);
  if (hit && (!allowFetch || Date.now() - hit.at < CHART_FETCH_EVERY_MS)) return hit;
  if (!allowFetch) return null;
  const cooldown = await readProviderCooldown(env, "gecko_ohlcv");
  if (cooldown > Date.now()) return hit || null;
  try {
    const response = await fetch(
      "https://api.geckoterminal.com/api/v2/networks/solana/pools/" + encodeURIComponent(pool) +
        "/ohlcv/" + CHART_TF[0] + "?aggregate=" + CHART_TF[1] + "&limit=40&currency=usd",
      { headers: { "Accept": "application/json;version=20230302" }, signal: AbortSignal.timeout(8000) }
    );
    if (response.status === 429) {
      await writeProviderCooldown(env, "gecko_ohlcv", Date.now() + 60 * 1000);
      return hit || null;
    }
    if (!response.ok) return hit || null;
    const payload = await response.json();
    const list = payload?.data?.attributes?.ohlcv_list;
    if (!Array.isArray(list)) return hit || null;
    const candles = list.map(r => ({
      time: Number(r[0]), open: Number(r[1]), high: Number(r[2]),
      low: Number(r[3]), close: Number(r[4]), volume: Number(r[5])
    })).filter(c => [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite))
      .sort((a, b) => a.time - b.time);
    const entry = { at: Date.now(), candles };
    chartCache.set(pool, entry);
    while (chartCache.size > 60) chartCache.delete(chartCache.keys().next().value);
    return entry;
  } catch (error) {
    console.warn("chart fetch failed", pool, String(error?.message || error));
    return hit || null;
  }
}
// Chart check before a paper buy: "" means the closed 5m candles show a steady up-trend.
// Missing or old candles never allow a buy.
const CHART_MISSING = "چارت بەردەست نییە یان کۆنە";
function chartEntryReason(candles, now = Date.now()) {
  const closed = Array.isArray(candles) ? candles.slice(0, -1) : [];
  if (closed.length < 21 || now / 1000 - closed[closed.length - 1].time > 20 * 60) return CHART_MISSING;
  const ema = n => closed.reduce((avg, c, i) => i ? avg + (c.close - avg) * 2 / (n + 1) : c.close, 0);
  const fast = ema(9), slow = ema(21), last = closed[closed.length - 1].close;
  if (!(fast > slow && last > fast)) return "چارت: ڕەوت بەرەو سەرەوە نییە";
  if (!(last > closed[closed.length - 4].close)) return "چارت: لە ١٥ خولەکی دواییدا بەرز نەبووەتەوە";
  if (last > slow * 1.15) return "چارت: زۆر بەرز بووەتەوە (ڕاکردن بەدوایدا مەترسیدارە)";
  const volume = list => list.reduce((a, c) => a + (c.volume || 0), 0);
  if (volume(closed.slice(-3)) < volume(closed.slice(-6, -3)) * 0.5) return "چارت: قەبارەی مامەڵە کز دەبێت";
  return "";
}
// Returns "" or an exit reason, using only CLOSED 5m candles (the last candle is still forming).
function chartExitReason(candles, price, peakPrice, gainPct, peakGainPct) {
  if (!Array.isArray(candles) || candles.length < 8) return "";
  const closed = candles.slice(0, -1);
  if (closed.length < 6) return "";
  // ATR(14) of closed candles
  const tr = [];
  for (let i = 1; i < closed.length; i++) {
    const c = closed[i], pc = closed[i - 1].close;
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc)));
  }
  const recent = tr.slice(-14);
  const atr = recent.reduce((a, b) => a + b, 0) / recent.length;
  if (peakGainPct >= CHART_MIN_PEAK_PCT && atr > 0) {
    const dist = Math.min(peakPrice * CHART_MAX_DIST_PCT / 100,
      Math.max(peakPrice * CHART_MIN_DIST_PCT / 100, atr * CHART_ATR_MULT));
    if (price <= peakPrice - dist) return "chart-atr-trail";
  }
  if (gainPct >= CHART_MIN_PROFIT_PCT) {
    const last = closed[closed.length - 1];
    const prevLow = Math.min(closed[closed.length - 2].low, closed[closed.length - 3].low);
    if (last.close < prevLow) return "chart-structure-break";
    const v3 = closed.slice(-3).reduce((a, c) => a + c.volume, 0);
    const p3 = closed.slice(-6, -3).reduce((a, c) => a + c.volume, 0);
    if (p3 > 0 && v3 < p3 * 0.3) return "chart-volume-fade";
  }
  // "Dead chart": no real trading any more and not in profit. Frees the slot without using holding time.
  if (gainPct < CHART_MIN_PROFIT_PCT) {
    const nowSec = Date.now() / 1000;
    const recentCount = closed.filter(c => c.time >= nowSec - CHART_DEAD_WINDOW_SEC).length;
    if (recentCount <= 1) return "chart-dead";
    const last6 = closed.slice(-6), prev6 = closed.slice(-12, -6);
    if (last6.length === 6 && prev6.length === 6) {
      const avgRange = last6.reduce((a, c) => a + (c.close > 0 ? (c.high - c.low) / c.close * 100 : 0), 0) / 6;
      const v6 = last6.reduce((a, c) => a + c.volume, 0);
      const pv6 = prev6.reduce((a, c) => a + c.volume, 0);
      if (avgRange < CHART_DEAD_RANGE_PCT && pv6 > 0 && v6 < pv6 * CHART_DEAD_VOL_RATIO) return "chart-dead";
    }
  }
  return "";
}
async function refreshTrades(state, env) {
  const open = state.trades.filter(t => !t.sold);
  if (!open.length) return 0;
  const addresses = [...new Set(open.map(t => t.mint).filter(Boolean))].slice(0, 30);
  const best = new Map();
  let dexFailure = null;
  try {
    const data = await getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + addresses.map(encodeURIComponent).join(","), env, 5);
    for (const pair of (data.pairs || []).filter(p => p.chainId === "solana")) {
      const mint = pair.baseToken?.address;
      if (!mint) continue;
      if (!best.has(mint) || Number(pair.liquidity?.usd || 0) > Number(best.get(mint).liquidity?.usd || 0)) best.set(mint, pair);
    }
  } catch (error) {
    dexFailure = error;
  }

  // If DexScreener is throttled, use Jupiter's exact-mint token lookup rather
  // than leaving all open paper positions with stale prices. Requests are
  // paced by getJupiterMarketForMint and cached per mint.
  let fallbackSuccesses = 0;
  if (dexFailure) {
    for (const trade of open) {
      try {
        const market = await getJupiterMarketForMint(trade.mint, env);
        if (Number(market?.priceUsd) > 0) {
          best.set(trade.mint, market);
          fallbackSuccesses++;
        }
      } catch (error) {
        console.warn("Jupiter price fallback failed", trade.mint, String(error?.message || error));
      }
    }
    if (!fallbackSuccesses) {
      throw new Error("DexScreener price refresh failed (" + String(dexFailure?.message || dexFailure) +
        "); Jupiter fallback returned no usable prices");
    }
  }

  let sold = 0;
  // v9: refresh candles for the open positions whose chart data is the stalest (a few per tick, rate-limit friendly).
  {
    const pools = [...new Set(open.map(t => t.pairAddress ||
      (best.get(t.mint)?.pairAddress && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(best.get(t.mint).pairAddress)) ? String(best.get(t.mint).pairAddress) : null)
    ).filter(Boolean))]
      .map(pool => ({ pool, at: chartCache.get(pool)?.at || 0 }))
      .filter(x => Date.now() - x.at >= CHART_FETCH_EVERY_MS)
      .sort((a, b) => a.at - b.at)
      .slice(0, CHART_MAX_FETCH_PER_TICK);
    for (const x of pools) await getChartCandles(x.pool, env, true);
  }
  const closeTrade = (trade, sellPrice, reason) => {
    const saleValue = Number((Number(trade.tokens) * sellPrice).toFixed(2));
    state.balance = Number((state.balance + saleValue).toFixed(2));
    const buyP = Number(trade.buyPrice);
    Object.assign(trade, {
      sold: true, sellPrice, saleValue, sellReason: reason,
      soldAt: new Date().toISOString(),
      // v9: log data needed to tune exits later
      peakGainPct: buyP > 0 ? Number(((Number(trade.peakPrice || buyP) / buyP - 1) * 100).toFixed(1)) : null,
      heldMin: Math.round((Date.now() - (Date.parse(trade.boughtAt) || Date.now())) / 60000)
    });
    sold++;
  };
  for (const trade of open) {
    const price = Number(best.get(trade.mint)?.priceUsd || 0);
    if (!(price > 0)) {
      // No price at all for a long time: the pool was most likely rugged or
      // delisted. Write the position off instead of showing it as open forever.
      // Only applies when the price source itself worked (no provider outage).
      if (!dexFailure) {
        const lastSeen = Date.parse(trade.lastPriceAt || trade.boughtAt || "") || 0;
        if (lastSeen && Date.now() - lastSeen > NO_PRICE_WRITEOFF_MS) {
          closeTrade(trade, 0, "no-price-writeoff");
        }
      }
      continue;
    }
    trade.currentPrice = price;
    trade.lastPriceAt = new Date().toISOString();
    const pairAddr = best.get(trade.mint)?.pairAddress;
    if (pairAddr && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(pairAddr))) trade.pairAddress = String(pairAddr);
    const buy = Number(trade.buyPrice);
    trade.peakPrice = Math.max(Number(trade.peakPrice || buy), price);
    const gain = (price / buy - 1) * 100;
    const peakGain = (trade.peakPrice / buy - 1) * 100;
    const fromPeak = (1 - price / trade.peakPrice) * 100;
    let reason = "";
    if (trade.strategy === "trend") {
      // Same exit rules as the strategy lab: measured from the quoted price, no chart rules.
      const rule = STRATEGIES.trend, entry = Number(trade.quotedPrice);
      const change = (price / entry - 1) * 100;
      if (change >= rule.tp) reason = "take-profit";
      else if (change <= -rule.sl) reason = "stop-loss";
      else if ((trade.peakPrice / entry - 1) * 100 >= rule.trail[0] && price <= trade.peakPrice * (1 - rule.trail[1] / 100)) reason = "trailing-stop";
      else if (Date.now() - Date.parse(trade.boughtAt) >= rule.holdH * 3600e3) reason = TREND_MAX_HOLD;
      else {
        // Chart reading: in profit and a closed candle breaks below the two before it => take the profit now.
        const chart = chartCache.get(trade.pairAddress);
        if (chart && Date.now() - chart.at < CHART_FRESH_MS &&
            chartExitReason(chart.candles, price, trade.peakPrice, gain, peakGain) === "chart-structure-break") {
          reason = "chart-structure-break";
        }
      }
    }
    else if (gain >= TAKE_PROFIT_PCT) reason = "take-profit";
    else if (gain <= -STOP_LOSS_PCT) reason = "stop-loss";
    else {
      // v9: chart-based exits (the hard stop-loss above always runs every tick, chart rules run on fresh candles)
      let chartFresh = false;
      if (trade.pairAddress) {
        const entry = chartCache.get(trade.pairAddress);
        if (entry && Date.now() - entry.at < CHART_FRESH_MS) {
          chartFresh = true;
          reason = chartExitReason(entry.candles, price, trade.peakPrice, gain, peakGain);
        }
      }
      // Fallback when no fresh candles: the old fixed trailing stop.
      if (!reason && !chartFresh && peakGain >= TRAIL_START_PCT && fromPeak >= TRAIL_DROP_PCT) reason = "trailing-stop";
    }
    if (reason) closeTrade(trade, price * (1 - SLIPPAGE_PCT / 100), reason);
  }
  if (fallbackSuccesses) state.lastPriceProvider = "Jupiter fallback (" + fallbackSuccesses + "/" + open.length + ")";
  else state.lastPriceProvider = "DexScreener";
  return sold;
}
// The automatic PAPER bot follows the lab's "trend" rules: coins older than 1 day, liquidity
// over $100k, already rising. Every safety check of inspectMint still has to pass as well.
const TREND_MAX_HOLD = "کاتی ٢٤ سەعات تەواو بوو";
const TREND_LISTS = [
  ["Jupiter trending", "/tokens/v2/toptrending/1h?limit=100"],
  ["Jupiter organic", "/tokens/v2/toporganicscore/24h?limit=100"]
];
const TREND_RETRY_MS = 30 * 60 * 1000;
// The paper bot accepts smaller and slower-rising coins than the lab's "trend" (which stays unchanged).
const TREND_ENTRY = { ...STRATEGIES.trend, liq: 30000, h1: [1, 30] };
const TREND_BET = 10; // virtual dollars per paper buy

async function getTrendCandidates(env) {
  const headers = { Accept: "application/json" };
  if (env?.JUPITER_API_KEY) headers["x-api-key"] = String(env.JUPITER_API_KEY).trim();
  const sources = [], errors = [], found = new Map(), hints = new Map();
  for (const [index, [name, path]] of TREND_LISTS.entries()) {
    if (index) await new Promise(resolve => setTimeout(resolve, 2500)); // keyless rate limit
    try {
      const response = await fetch("https://api.jup.ag" + path, { headers, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const list = await response.json();
      if (!Array.isArray(list)) throw new Error("invalid response");
      let fit = 0;
      for (const raw of list) {
        const token = readToken(raw, Date.now());
        if (token && matches(TREND_ENTRY, token)) { found.set(token.mint, token); hints.set(token.mint, raw); fit++; }
      }
      sources.push({ name, ok: true, candidates: fit });
    } catch (error) {
      sources.push({ name, ok: false, candidates: 0 });
      errors.push(name + ": " + String(error?.message || error));
    }
  }
  return { tokens: [...found.values()], hints, diagnostics: { sources, errors, totalCandidates: found.size } };
}

// A manual buy/sell saved while a cron run was working must not be overwritten by that run.
function adoptManualTrades(state, latest) {
  for (const manual of latest.trades || []) {
    if (!manual.manualAt) continue;
    const i = state.trades.findIndex(t => t.mint === manual.mint && t.boughtAt === manual.boughtAt);
    if (i < 0 || state.trades[i].manualAt === manual.manualAt) continue;
    const mine = state.trades[i];
    let delta = Number(manual.manualCash || 0) - Number(mine.manualCash || 0);
    if (mine.sold && !mine.manualAt) delta -= Number(mine.saleValue || 0); // the run sold it too: manual wins
    state.balance = Number((state.balance + delta).toFixed(2));
    state.trades[i] = manual;
  }
}

async function autoBuy(state, env) {
  if (!state.autoEnabled || state.paused || state.balance < TREND_BET || state.trades.filter(t => !t.sold).length >= MAX_OPEN_POSITIONS) return "Auto-buy inactive, paused, or limit reached.";
  const { tokens, hints, diagnostics } = await getTrendCandidates(env);
  state.lastDiscoveryDiagnostics = diagnostics;
  const report = diagnostics.sources.map(source => ({
    status: source.ok ? "discovery-source" : "discovery-error",
    mint: source.name,
    reasons: [source.ok ? ("Candidates received: " + source.candidates) : "Source request failed"]
  }));
  const traded = new Set(state.trades.map(t => t.mint));
  state.pendingMints = []; // the old queue of brand-new coins is not used by the trend rules
  state.deferredMints = state.deferredMints.filter(item => Number(item.retryAt) > Date.now());
  const waiting = new Set(state.deferredMints.map(item => item.mint));
  const maxInspect = Math.max(1, Math.min(8, Number(env?.MAX_INSPECT) || DEFAULT_INSPECT));
  const batch = tokens.filter(t => !traded.has(t.mint) && !waiting.has(t.mint)).slice(0, maxInspect).map(t => t.mint);
  const settled = await Promise.allSettled(batch.map(mint => inspectMint(mint, env, hints.get(mint))));
  let bought = 0;
  for (let i = 0; i < batch.length; i++) {
    const mint = batch[i];
    const outcome = settled[i];
    if (outcome.status === "rejected") {
      // Unknown or unavailable data always means no simulated purchase.
      state.deferredMints.push({ mint, retryAt: Date.now() + 5 * 60 * 1000 });
      report.push({ mint, status: "blocked-error", reasons: [String(outcome.reason?.message || "داتای پشکنین بەردەست نییە")] });
      continue;
    }
    const result = outcome.value;
    if (!result.ok) {
      // Market conditions change, so a rejected coin is looked at again later.
      state.deferredMints.push({ mint, retryAt: Date.now() + TREND_RETRY_MS });
      report.push({ mint, status: "rejected", reasons: result.reasons });
      continue;
    }
    if (state.balance < TREND_BET || state.trades.filter(t => !t.sold).length >= MAX_OPEN_POSITIONS) break;
    const pool = String(result.market?.pairAddress || "");
    const chart = pool ? await getChartCandles(pool, env, true) : null;
    let chartWhy = chartEntryReason(chart?.candles);
    if (chartWhy === CHART_MISSING) {
      // The free chart source is often rate limited: then the last 5 minutes (from Jupiter) decide.
      const m5 = hints.get(mint)?.stats5m?.priceChange;
      chartWhy = typeof m5 === "number" && m5 >= 0 && m5 <= 8 ? "" : "چارت بەردەست نییە؛ ٥ خولەکی دوایی گونجاو نییە";
    }
    if (chartWhy) {
      state.deferredMints.push({ mint, retryAt: Date.now() + 5 * 60 * 1000 });
      report.push({ mint, status: "rejected", reasons: [chartWhy] });
      continue;
    }
    state.balance = Number((state.balance - TREND_BET).toFixed(2));
    const fillPrice = result.price * (1 + SLIPPAGE_PCT / 100); // simulated slippage on buy
    state.trades.push({
      mint, name: result.market?.baseToken?.name || "Unknown token",
      symbol: result.market?.baseToken?.symbol || "",
      imageUrl: result.market?.imageUrl || result.market?.info?.imageUrl || null,
      amount: TREND_BET, buyPrice: fillPrice, quotedPrice: result.price, currentPrice: result.price,
      peakPrice: fillPrice, lastPriceAt: new Date().toISOString(),
      tokens: TREND_BET / fillPrice, sold: false, boughtAt: new Date().toISOString(),
      mode: "paper", riskChecks: "passed", entry: entryFeatures(result), strategy: "trend", pairAddress: pool
    });
    bought++;
    report.push({ mint, status: "bought-paper", reasons: ["هەموو پشکنینەکانی تێپەڕاند"] });
  }
  state.deferredMints = state.deferredMints.slice(-1000);
  state.lastScanReport = report.slice(0, 20);
  const errorText = diagnostics.errors.length ? " Source errors: " + diagnostics.errors.join(" | ") + "." : "";
  return "Trend rules: " + diagnostics.totalCandidates + " coins fit, checked " + batch.length + ", paper buys: " + bought + "." + errorText;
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

// CSP for the dashboard: inline scripts are allowed only by their SHA-256 hash,
// computed from the HTML actually being served, so edits to index.html keep working.
async function dashboardCsp(html, frameAncestors) {
  const hashes = [];
  const source = html.replace(/\r\n?/g, "\n");
  for (const [, attrs, code] of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\ssrc\s*=/i.test(attrs)) continue;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
    hashes.push("'sha256-" + btoa(String.fromCharCode(...new Uint8Array(digest))) + "'");
  }
  return [
    "default-src 'self'",
    "script-src 'self' " + hashes.join(" "),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "connect-src 'self' https://api.dexscreener.com https://api.geckoterminal.com https://api.rugcheck.xyz https://lite-api.jup.ag https://api.jup.ag https://solana-rpc.publicnode.com https://solana.drpc.org https://api.mainnet-beta.solana.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors " + frameAncestors
  ].join("; ");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
        
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, build: BUILD_ID, frontend: "premium-dashboard-v2", asset: "index.html" });
    }
    if (url.pathname === "/api/login" && request.method === "POST") {
      try {
        const { password } = await request.json();
        const expected = env.BOT_LOGIN_PASSWORD;
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        const loginKey = "login_fail:" + ip;
        const failures = await env.BOT_STATE.get(loginKey, "json") || { count: 0 };
        if (Number(failures.count || 0) >= 5) {
          return json({ error: "زۆر هەوڵی چوونەژوورەوە دراوە؛ ١٥ خولەک چاوەڕێ بکە." }, 429);
        }
        if (!expected || typeof password !== "string" || password !== expected) {
          await env.BOT_STATE.put(loginKey, JSON.stringify({
            count: Number(failures.count || 0) + 1
          }), { expirationTtl: 900 });
          return json({ error: "وشەی نهێنی هەڵەیە" }, 401);
        }
        await env.BOT_STATE.delete(loginKey);
        const profile = await readProfile(env);
        if (profile.totpEnabled && profile.totpSecret) {
          const challengeId = crypto.randomUUID();
          await env.BOT_STATE.put("mfa_challenge:" + challengeId, JSON.stringify({ createdAt: Date.now(), attempts: 0 }), { expirationTtl: 300 });
          return json({ ok: true, mfaRequired: true, challengeId });
        }
        const token = crypto.randomUUID();
        const expiresAt = Date.now() + SESSION_MS;
        await env.BOT_STATE.put("session:" + token, JSON.stringify({ expiresAt }), { expirationTtl: Math.ceil(SESSION_MS / 1000) });
        return json({ ok: true, token });
      } catch (error) { console.error("Login handler error", String(error?.message || error)); return json({ error: "داواکاری هەڵەیە" }, 400); }
    }
    if (url.pathname === "/api/login/totp" && request.method === "POST") {
      try {
        const { challengeId, code } = await request.json();
        if (typeof challengeId !== "string" || typeof code !== "string") return json({ error: "کۆدی پشتڕاستکردنەوە نادروستە" }, 400);
        const key = "mfa_challenge:" + challengeId;
        const challenge = await env.BOT_STATE.get(key, "json");
        if (!challenge || Date.now() - Number(challenge.createdAt || 0) > 300000) return json({ error: "کاتی چوونەژوورەوە تەواو بوو؛ دووبارە هەوڵ بدە" }, 401);
        if (Number(challenge.attempts || 0) >= 5) { await env.BOT_STATE.delete(key); return json({ error: "هەوڵەکان تەواو بوون؛ دووبارە بچۆ ژوورەوە" }, 429); }
        const profile = await readProfile(env);
        let valid = profile.totpEnabled && profile.totpSecret && await verifyTotp(profile.totpSecret, code);
        if (!valid && profile.backupHash) {
          const submittedHash = await hashText(String(code).trim().toUpperCase());
          if (submittedHash === profile.backupHash) {
            valid = true;
            profile.backupHash = null;
            await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          }
        }
        if (!valid) {
          challenge.attempts = Number(challenge.attempts || 0) + 1;
          await env.BOT_STATE.put(key, JSON.stringify(challenge), { expirationTtl: 300 });
          return json({ error: "کۆدی Authenticator هەڵەیە" }, 401);
        }
        await env.BOT_STATE.delete(key);
        const token = crypto.randomUUID();
        const expiresAt = Date.now() + SESSION_MS;
        await env.BOT_STATE.put("session:" + token, JSON.stringify({ expiresAt }), { expirationTtl: Math.ceil(SESSION_MS / 1000) });
        return json({ ok: true, token });
      } catch { return json({ error: "نەتوانرا کۆدی پشتڕاستکردنەوە بپشکنرێت" }, 400); }
    }
    if (url.pathname === "/api/logout" && request.method === "POST") {
      const header = request.headers.get("Authorization") || "";
      const match = header.match(/^Bearer ([0-9a-f-]{36})$/i);
      if (match && env?.BOT_STATE) await env.BOT_STATE.delete("session:" + match[1]);
      return json({ ok: true });
    }
    if (url.pathname.startsWith("/api/")) {
      if (!(await authorized(request, env))) return json({ error: "Unauthorized" }, 401);
      const authHeader = request.headers.get("Authorization") || "";
      const sessionMatch = authHeader.match(/^Bearer ([0-9a-f-]{36})$/i);
      const sessionId = sessionMatch ? sessionMatch[1] : null;
      if (url.pathname === "/api/design-settings" && request.method === "GET") {
        const defaults = { theme: "purple", mode: "dark", density: "comfortable", scale: "normal", layout: "grid", accent: "#8b5cf6", background: "aurora", font: "noto", radius: 18, visible: { scan: true, token: true, market: true, security: true, holders: true, selling: true, botStats: true, trades: true, reports: true, notice: true } };
        const saved = await env.BOT_STATE.get("owner_design_settings", "json");
        return json({ ok: true, settings: { ...defaults, ...(saved && typeof saved === "object" ? saved : {}), visible: { ...defaults.visible, ...(saved?.visible && typeof saved.visible === "object" ? saved.visible : {}) } } });
      }
      if (url.pathname === "/api/design-settings" && request.method === "POST") {
        try {
          const body = await request.json();
          const defaults = { theme: "purple", mode: "dark", density: "comfortable", scale: "normal", layout: "grid", accent: "#8b5cf6", background: "aurora", font: "noto", radius: 18, visible: { scan: true, token: true, market: true, security: true, holders: true, selling: true, botStats: true, trades: true, reports: true, notice: true } };
          const allowed = { theme: ["purple", "blue", "green", "rose"], mode: ["dark", "light"], density: ["compact", "comfortable", "spacious"], scale: ["small", "normal", "large"], layout: ["grid", "single", "wide"], background: ["aurora", "midnight", "slate", "black"], font: ["noto", "system", "arial", "serif"] };
          const panelKeys = ["header", "scan", "token", "market", "security", "holders", "selling", "botStats", "trades", "reports", "notice"];
          const settings = {};
          for (const [key, values] of Object.entries(allowed)) settings[key] = values.includes(body[key]) ? body[key] : defaults[key];
          settings.accent = /^#[0-9a-f]{6}$/i.test(String(body.accent || "")) ? String(body.accent) : defaults.accent;
          settings.radius = Number.isFinite(Number(body.radius)) ? Math.max(4, Math.min(30, Number(body.radius))) : defaults.radius;
          settings.visible = {};
          for (const key of Object.keys(defaults.visible)) settings.visible[key] = body.visible && body.visible[key] === false ? false : true;
          if (body.geometry && typeof body.geometry === "object" && !Array.isArray(body.geometry)) {
            settings.geometry = {};
            for (const key of panelKeys) {
              const g = body.geometry[key];
              if (!g || typeof g !== "object" || Array.isArray(g)) continue;
              const clamp = (value, min, max, fallback) => {
                const n = Number(value);
                return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
              };
              settings.geometry[key] = {
                x: clamp(g.x, 0, 95, 0),
                y: clamp(g.y, key === "header" ? 0 : 48, 1320, key === "header" ? 0 : 48),
                w: clamp(g.w, 18, 100, 40),
                h: clamp(g.h, 55, 500, 120)
              };
            }
          }
          settings.updatedAt = new Date().toISOString();
          await env.BOT_STATE.put("owner_design_settings", JSON.stringify(settings));
          return json({ ok: true, settings });
        } catch (error) {
          console.error("Design settings save failed", String(error?.message || error));
          return json({ error: "پاشەکەوتکردنی ڕێکخستنەکانی دیزاین سەرکەوتوو نەبوو" }, 400);
        }
      }
      if (url.pathname === "/api/profile" && request.method === "GET") {
        const profile = await readProfile(env);
        if (!profile.accountId) {
          profile.accountId = "SB-" + crypto.randomUUID().slice(0, 8).toUpperCase();
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
        }
        return json({
          ok: true,
          profile: {
            displayName: String(profile.displayName || ""),
            accountId: profile.accountId,
            email: String(profile.email || ""),
            phone: String(profile.phone || ""),
            emailVerified: profile.emailVerified === true,
            phoneVerified: profile.phoneVerified === true,
            totpEnabled: profile.totpEnabled === true
          }
        });
      }
      if (url.pathname === "/api/profile" && request.method === "POST") {
        try {
          const body = await request.json();
          const current = await readProfile(env);
          const email = String(body.email ?? current.email ?? "").trim().toLowerCase();
          const phone = String(body.phone ?? current.phone ?? "").trim();
          const displayName = String(body.displayName ?? current.displayName ?? "").trim();
          if (displayName.length > 40) return json({ error: "ناوەکە زۆر درێژە" }, 400);
          if (email.length > 254 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
            return json({ error: "ناونیشانی Gmail دروست نییە" }, 400);
          }
          if (phone.length > 20 || (phone && !/^\+[1-9]\d{7,14}$/.test(phone))) {
            return json({ error: "ژمارەی مۆبایل بە شێوەی نێودەوڵەتی بنووسە؛ نموونە +9647xxxxxxxxx" }, 400);
          }
          const profile = await readProfile(env);
          profile.emailVerified = email === String(profile.email || "").toLowerCase() && profile.emailVerified === true;
          profile.phoneVerified = phone === String(profile.phone || "") && profile.phoneVerified === true;
          profile.email = email;
          profile.phone = phone;
          profile.displayName = displayName;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          return json({ ok: true, profile: {
            email: profile.email, phone: profile.phone,
            emailVerified: profile.emailVerified, phoneVerified: profile.phoneVerified,
            totpEnabled: profile.totpEnabled === true
          }});
        } catch { return json({ error: "زانیارییەکانی پرۆفایل پاشەکەوت نەکران" }, 400); }
      }
      if (url.pathname === "/api/verify/email/send" && request.method === "POST") {
        try {
          const profile = await readProfile(env);
          const email = String(profile.email || "").trim().toLowerCase();
          if (!email) return json({ error: "سەرەتا Gmail لە پرۆفایل پاشەکەوت بکە" }, 400);
          if (profile.emailVerified) return json({ error: "Gmail پێشتر پشتڕاست کراوەتەوە" }, 409);
          if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) return json({ error: "خزمەتگوزاری ئیمەیڵ ئامادە نییە؛ RESEND_API_KEY و RESEND_FROM_EMAIL لە Cloudflare زیاد بکە" }, 503);
          const rateKey = "verify_rate:email:" + sessionId;
          if (await env.BOT_STATE.get(rateKey)) return json({ error: "تکایە پێش ناردنی کۆدی نوێ ٦٠ چرکە چاوەڕێ بکە" }, 429);
          const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
          const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({
              from: env.RESEND_FROM_EMAIL, to: [email],
              subject: "Solana Smart Bot - Email verification",
              text: "Your verification code is " + code + ". It expires in 10 minutes. If you did not request this, ignore this email."
            })
          });
          if (!response.ok) {
            const detail = await response.text();
            console.error("Email provider error", response.status, detail.slice(0, 300));
            return json({ error: "ناردنی ئیمەیڵ سەرکەوتوو نەبوو؛ دڵنیابە ناونیشانی نێرەر لە Resend پشتڕاست کراوەتەوە" }, 502);
          }
          await env.BOT_STATE.put("verify_code:email:" + sessionId, JSON.stringify({ hash: await hashText(code), target: email, createdAt: Date.now(), attempts: 0 }), { expirationTtl: 600 });
          await env.BOT_STATE.put(rateKey, "1", { expirationTtl: 60 });
          return json({ ok: true });
        } catch (error) { console.error("Email verification send failed", String(error?.message || error)); return json({ error: "ناردنی کۆدی Gmail سەرکەوتوو نەبوو" }, 502); }
      }
      if (url.pathname === "/api/verify/email/confirm" && request.method === "POST") {
        try {
          const body = await request.json();
          const key = "verify_code:email:" + sessionId;
          const pending = await env.BOT_STATE.get(key, "json");
          const profile = await readProfile(env);
          if (!pending || pending.target !== String(profile.email || "").toLowerCase() || Date.now() - Number(pending.createdAt || 0) > 600000) return json({ error: "کۆدەکە بەسەرچووە؛ دووبارە داوای کۆد بکە" }, 410);
          if (!/^\d{6}$/.test(String(body.code || "")) || await hashText(String(body.code).trim()) !== pending.hash) {
            pending.attempts = Number(pending.attempts || 0) + 1;
            if (pending.attempts >= 5) await env.BOT_STATE.delete(key);
            else await env.BOT_STATE.put(key, JSON.stringify(pending), { expirationTtl: 600 });
            return json({ error: pending.attempts >= 5 ? "هەوڵەکان تەواو بوون؛ کۆدی نوێ داوا بکە" : "کۆدی Gmail هەڵەیە" }, 401);
          }
          profile.emailVerified = true;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          await env.BOT_STATE.delete(key);
          return json({ ok: true });
        } catch { return json({ error: "پشتڕاستکردنەوەی Gmail سەرکەوتوو نەبوو" }, 400); }
      }
      if (url.pathname === "/api/verify/phone/send" && request.method === "POST") {
        try {
          const profile = await readProfile(env);
          const phone = String(profile.phone || "").trim();
          if (!phone) return json({ error: "سەرەتا ژمارەی مۆبایل لە پرۆفایل پاشەکەوت بکە" }, 400);
          if (profile.phoneVerified) return json({ error: "ژمارەی مۆبایل پێشتر پشتڕاست کراوەتەوە" }, 409);
          if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM_NUMBER) return json({ error: "خزمەتگوزاری SMS ئامادە نییە؛ سێ Secret ـی Twilio لە Cloudflare زیاد بکە" }, 503);
          const rateKey = "verify_rate:phone:" + sessionId;
          if (await env.BOT_STATE.get(rateKey)) return json({ error: "تکایە پێش ناردنی کۆدی نوێ ٦٠ چرکە چاوەڕێ بکە" }, 429);
          const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
          const form = new URLSearchParams({ To: phone, From: env.TWILIO_FROM_NUMBER, Body: "Solana Smart Bot verification code: " + code + ". Expires in 10 minutes." });
          const credentials = btoa(env.TWILIO_ACCOUNT_SID + ":" + env.TWILIO_AUTH_TOKEN);
          const response = await fetch("https://api.twilio.com/2010-04-01/Accounts/" + encodeURIComponent(env.TWILIO_ACCOUNT_SID) + "/Messages.json", {
            method: "POST", headers: { "Authorization": "Basic " + credentials, "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString()
          });
          if (!response.ok) {
            const detail = await response.text();
            console.error("SMS provider error", response.status, detail.slice(0, 300));
            return json({ error: "ناردنی SMS سەرکەوتوو نەبوو؛ هەژمار و ژمارەی نێرەری Twilio بپشکنە" }, 502);
          }
          await env.BOT_STATE.put("verify_code:phone:" + sessionId, JSON.stringify({ hash: await hashText(code), target: phone, createdAt: Date.now(), attempts: 0 }), { expirationTtl: 600 });
          await env.BOT_STATE.put(rateKey, "1", { expirationTtl: 60 });
          return json({ ok: true });
        } catch (error) { console.error("SMS verification send failed", String(error?.message || error)); return json({ error: "ناردنی کۆدی SMS سەرکەوتوو نەبوو" }, 502); }
      }
      if (url.pathname === "/api/verify/phone/confirm" && request.method === "POST") {
        try {
          const body = await request.json();
          const key = "verify_code:phone:" + sessionId;
          const pending = await env.BOT_STATE.get(key, "json");
          const profile = await readProfile(env);
          if (!pending || pending.target !== String(profile.phone || "") || Date.now() - Number(pending.createdAt || 0) > 600000) return json({ error: "کۆدەکە بەسەرچووە؛ دووبارە داوای کۆد بکە" }, 410);
          if (!/^\d{6}$/.test(String(body.code || "")) || await hashText(String(body.code).trim()) !== pending.hash) {
            pending.attempts = Number(pending.attempts || 0) + 1;
            if (pending.attempts >= 5) await env.BOT_STATE.delete(key);
            else await env.BOT_STATE.put(key, JSON.stringify(pending), { expirationTtl: 600 });
            return json({ error: pending.attempts >= 5 ? "هەوڵەکان تەواو بوون؛ کۆدی نوێ داوا بکە" : "کۆدی SMS هەڵەیە" }, 401);
          }
          profile.phoneVerified = true;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          await env.BOT_STATE.delete(key);
          return json({ ok: true });
        } catch { return json({ error: "پشتڕاستکردنەوەی ژمارەی مۆبایل سەرکەوتوو نەبوو" }, 400); }
      }
      if (url.pathname === "/api/totp/setup" && request.method === "POST") {
        try {
          const profile = await readProfile(env);
          if (profile.totpEnabled) return json({ error: "Google Authenticator پێشتر چالاکە" }, 409);
          const bytes = crypto.getRandomValues(new Uint8Array(20));
          const secret = base32Encode(bytes);
          await env.BOT_STATE.put("totp_pending:" + sessionId, JSON.stringify({ secret, createdAt: Date.now() }), { expirationTtl: 300 });
          const account = encodeURIComponent(profile.email || "owner");
          const issuer = encodeURIComponent("Solana Smart Bot");
          const uri = "otpauth://totp/" + issuer + ":" + account +
            "?secret=" + secret + "&issuer=" + issuer + "&algorithm=SHA1&digits=6&period=30";
          return json({ ok: true, secret, uri, expiresIn: 300 });
        } catch { return json({ error: "نەیتوانی کلیلی Authenticator دروست بکات" }, 500); }
      }
      if (url.pathname === "/api/totp/verify" && request.method === "POST") {
        try {
          const body = await request.json();
          const pendingKey = "totp_pending:" + sessionId;
          const pending = await env.BOT_STATE.get(pendingKey, "json");
          if (!pending || Date.now() - Number(pending.createdAt || 0) > 300000) {
            return json({ error: "کاتی دامەزراندن تەواو بوو؛ دووبارە دەست پێبکە" }, 410);
          }
          if (!(await verifyTotp(pending.secret, String(body.code || "").trim()))) {
            return json({ error: "کۆدی Google Authenticator هەڵەیە" }, 401);
          }
          const profile = await readProfile(env);
          profile.totpSecret = pending.secret;
          profile.totpEnabled = true;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          await env.BOT_STATE.delete(pendingKey);
          return json({ ok: true, totpEnabled: true });
        } catch { return json({ error: "چالاککردنی Authenticator سەرکەوتوو نەبوو" }, 400); }
      }
      if (url.pathname === "/api/totp/disable" && request.method === "POST") {
        try {
          const body = await request.json();
          const profile = await readProfile(env);
          const failKey = "totp_disable_fail";
          const fails = Number((await env.BOT_STATE.get(failKey, "json"))?.count || 0);
          if (fails >= 5) return json({ error: "هەوڵەکان تەواو بوون؛ ١٥ خولەک چاوەڕێ بکە" }, 429);
          if (!profile.totpEnabled || !profile.totpSecret ||
              !(await verifyTotp(profile.totpSecret, String(body.code || "").trim()))) {
            await env.BOT_STATE.put(failKey, JSON.stringify({ count: fails + 1 }), { expirationTtl: 900 });
            return json({ error: "کۆدی ئێستای Authenticator هەڵەیە" }, 401);
          }
          profile.totpEnabled = false;
          profile.totpSecret = null;
          profile.backupHash = null;
          await env.BOT_STATE.put("admin_profile", JSON.stringify(profile));
          return json({ ok: true, totpEnabled: false });
        } catch { return json({ error: "ناچالاککردنی Authenticator سەرکەوتوو نەبوو" }, 400); }
      }
      // ===== SAFE-ONLY DISCOVERY: only coins that pass every safety check are returned =====
      if (url.pathname === "/api/discover" && request.method === "GET") {
        try {
          const profiles = await getLatestSolanaProfiles(env);
          const diagnostics = profiles.discoveryDiagnostics || { sources: [], errors: [], totalCandidates: profiles.length };
          const MAX_NEW_CHECKS = 3;
          const SAFE_TTL = 30 * 60 * 1000, REJECT_TTL = 60 * 60 * 1000, ERROR_TTL = 5 * 60 * 1000;
          const now = Date.now();
          let cache = await env.BOT_STATE.get("safe_discover_cache", "json");
          if (!cache || typeof cache !== "object") cache = {};
          for (const [m, e] of Object.entries(cache)) {
            if (!e) { delete cache[m]; continue; }
            const ttl = e.err ? ERROR_TTL : (e.ok ? SAFE_TTL : REJECT_TTL);
            if (now - Number(e.at || 0) > ttl) delete cache[m];
          }
          const seen = new Set();
          const candidates = [];
          for (const item of (Array.isArray(profiles) ? profiles : [])) {
            const mint = String(item?.tokenAddress || "");
            if (item?.chainId !== "solana" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || seen.has(mint)) continue;
            seen.add(mint);
            candidates.push(mint);
          }
          let checkedNow = 0, waiting = 0;
          for (const mint of candidates) {
            if (cache[mint]) continue;
            if (checkedNow >= MAX_NEW_CHECKS) { waiting++; continue; }
            checkedNow++;
            try {
              const r = await inspectMint(mint, env);
              const mk = r.market || {};
              cache[mint] = {
                at: Date.now(), ok: r.ok === true,
                reasons: r.ok ? [] : (r.reasons || []).slice(0, 3),
                name: mk.baseToken?.name || "Unknown token",
                symbol: mk.baseToken?.symbol || "",
                price: r.price,
                liq: Number(mk.liquidity?.usd || 0),
                vol: Number(mk.volume?.h24 || 0),
                url: mk.url || ("https://dexscreener.com/solana/" + mint)
              };
            } catch (e) {
              cache[mint] = { at: Date.now(), ok: false, err: true };
            }
          }
          cache = Object.fromEntries(
            Object.entries(cache).sort((a, b) => Number(b[1].at) - Number(a[1].at)).slice(0, 150)
          );
          await env.BOT_STATE.put("safe_discover_cache", JSON.stringify(cache), { expirationTtl: 7200 });
          const safeEntries = Object.entries(cache).filter(([, e]) => e.ok === true)
            .sort((a, b) => Number(b[1].liq) - Number(a[1].liq)).slice(0, 10);
          const tokens = safeEntries.map(([mint, e]) => ({
            mint,
            name: (e.name || "Unknown token") + (e.symbol ? " (" + e.symbol + ")" : ""),
            url: e.url, price: e.price, liquidity: e.liq, volume24h: e.vol, safe: true
          }));
          const rejectedCount = candidates.filter(m => cache[m] && !cache[m].ok && !cache[m].err).length;
          const errorCount = candidates.filter(m => cache[m]?.err).length;
          const message = tokens.length
            ? "تەنها ئەو کۆینانە نیشان دراون کە هەموو پشکنینەکانی ئاسایشیان تێپەڕاندووە."
            : "هیچ کۆینێکی سەلامەت نەدۆزرایەوە؛ " + rejectedCount + " ڕەتکرایەوە، " + waiting + " چاوەڕێی پشکنینن. دووبارە دوگمەکە دابگرە.";
          return json({ ok: true, tokens, diagnostics, filter: { checkedNow, rejected: rejectedCount, errors: errorCount, waiting }, message });
        } catch (error) {
          return json({ error: "نەتوانرا کۆینی نوێ بدۆزرێتەوە: " + String(error?.message || error) }, 503);
        }
      }
      // ===== Original unfiltered discovery (kept as a backup) =====
      if (url.pathname === "/api/discover-raw" && request.method === "GET") {
        try {
          const profiles = await getLatestSolanaProfiles(env);
          const state = await readState(env);
          const excluded = new Set([
            ...state.scannedMints,
            ...state.pendingMints,
            ...state.trades.map(trade => trade.mint)
          ]);
          const seen = new Set();
          const diagnostics = profiles.discoveryDiagnostics || { sources: [], errors: [], totalCandidates: profiles.length };
          const tokens = (Array.isArray(profiles) ? profiles : []).filter(item => {
            const mint = String(item?.tokenAddress || "");
            if (item?.chainId !== "solana" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || seen.has(mint) || excluded.has(mint)) return false;
            seen.add(mint); return true;
          }).slice(0, 10).map(item => ({ mint: item.tokenAddress, name: item.description || "Solana token", url: item.url || null }));
          return json({ ok: true, tokens, diagnostics });
        } catch (error) {
          return json({ error: "نەتوانرا کۆینی نوێ بدۆزرێتەوە: " + String(error?.message || error) }, 503);
        }
      }
      if (url.pathname === "/api/scan" && request.method === "POST") {
        try {
          const body = await request.json();
          const mint = String(body.mint || "").trim();
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          const result = await inspectMint(mint, env);
          const market = result.market;
          const tx = market.txns?.h24 || {};
          const data = {
            tokenAddress: mint, ok: result.ok, reasons: result.reasons,
            name: market.baseToken?.name || "Unknown token",
            tick: market.baseToken?.symbol || "", price: result.price,
            chg: Number(market.priceChange?.h24 || 0), holders: null,
            holderAccountsChecked: result.holderAccountsChecked,
            buys: Number(tx.buys || 0), sells: Number(tx.sells || 0),
            vol: Number(market.volume?.h24 || 0), liq: Number(market.liquidity?.usd || 0),
            top: result.top, mint: result.mintAuthority, freeze: result.freezeAuthority,
            largestPct: result.largestPct, largestObservedPct: result.largestObservedPct,
            topTenPct: result.topTenPct, topTenObservedPct: result.topTenObservedPct,
            holderCoveragePct: result.holderCoveragePct, unobservedPct: result.unobservedPct,
            holderTokenAccountsChecked: result.holderTokenAccountsChecked,
            rugScore: result.rugScore, pairAddress: market.pairAddress || null,
            dexUrl: market.url || null, imageUrl: market.imageUrl || market.info?.imageUrl || null
          };
          const state = await readState(env);
          state.lastScanReport = [{ mint, status: result.ok ? "passed" : "rejected", reasons: result.reasons, scannedAt: new Date().toISOString() }, ...state.lastScanReport].slice(0, 20);
          // Persist the most recent complete scan so the four dashboard metrics survive refreshes.
          state.lastScanData = data;
          await saveState(env, state);
          return json({ ok: true, data });
        } catch (error) {
          return json({ error: "پشکنینی کۆین سەرکەوتوو نەبوو: " + String(error?.message || error) }, 503);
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
            env, 5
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
      // ===== Live price (polled every few seconds by the dashboard / chart) =====
      if (url.pathname === "/api/live" && request.method === "GET") {
        try {
          const mint = String(url.searchParams.get("mint") || "").trim();
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          const dex = await getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), env, 4);
          const pair = (dex.pairs || []).filter(p => p.chainId === "solana" && p.baseToken?.address === mint)
            .sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
          if (!pair) return json({ error: "بازاڕی ئەم کۆینە نەدۆزرایەوە" }, 404);
          return json({
            ok: true, mint, ts: Date.now(), pairAddress: pair.pairAddress || null,
            price: Number(pair.priceUsd || 0),
            change: {
              m5: Number(pair.priceChange?.m5 || 0), h1: Number(pair.priceChange?.h1 || 0),
              h6: Number(pair.priceChange?.h6 || 0), h24: Number(pair.priceChange?.h24 || 0)
            },
            volume: { h1: Number(pair.volume?.h1 || 0), h24: Number(pair.volume?.h24 || 0) },
            liquidity: Number(pair.liquidity?.usd || 0),
            txns: { h1: pair.txns?.h1 || null, h24: pair.txns?.h24 || null }
          });
        } catch (error) {
          return json({ error: "Live price lookup failed: " + String(error?.message || error) }, 503);
        }
      }
      // ===== OHLCV candles for the exchange-style chart =====
      if (url.pathname === "/api/ohlcv" && request.method === "GET") {
        try {
          const mint = String(url.searchParams.get("mint") || "").trim();
          const tf = String(url.searchParams.get("tf") || "5m");
          const frame = OHLCV_FRAMES[tf];
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          if (!frame) return json({ error: "ماوەی چارت دروست نییە" }, 400);
          const cacheKey = mint + "|" + tf;
          const hit = ohlcvCache.get(cacheKey);
          if (hit && Date.now() - hit.at < (tf === "1m" ? 10000 : 30000)) return json(hit.body);
          let pool = String(url.searchParams.get("pool") || "").trim();
          if (pool && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) pool = "";
          if (!pool) {
            const dex = await getDexJson("https://api.dexscreener.com/latest/dex/tokens/" + encodeURIComponent(mint), env, 30);
            const pair = (dex.pairs || []).filter(p => p.chainId === "solana" && p.baseToken?.address === mint)
              .sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
            pool = String(pair?.pairAddress || "");
            if (!pool) return json({ error: "پۆڵی بازاڕ نەدۆزرایەوە" }, 404);
          }
          const cooldown = await readProviderCooldown(env, "gecko_ohlcv");
          if (cooldown > Date.now()) {
            if (hit) return json(hit.body);
            return json({ error: "چارت کاتی پشوویە؛ دوای چەند چرکەیەک دووبارە هەوڵ بدە" }, 429);
          }
          const response = await fetch(
            "https://api.geckoterminal.com/api/v2/networks/solana/pools/" + encodeURIComponent(pool) +
              "/ohlcv/" + frame[0] + "?aggregate=" + frame[1] + "&limit=200&currency=usd",
            { headers: { "Accept": "application/json;version=20230302" }, signal: AbortSignal.timeout(8000) }
          );
          if (response.status === 429) {
            await writeProviderCooldown(env, "gecko_ohlcv", Date.now() + 60 * 1000);
            if (hit) return json(hit.body);
            return json({ error: "GeckoTerminal HTTP 429" }, 429);
          }
          if (!response.ok) throw new Error("GeckoTerminal HTTP " + response.status);
          const payload = await response.json();
          const list = payload?.data?.attributes?.ohlcv_list;
          if (!Array.isArray(list)) throw new Error("no candle data");
          const candles = list.map(r => ({
            time: Number(r[0]), open: Number(r[1]), high: Number(r[2]),
            low: Number(r[3]), close: Number(r[4]), volume: Number(r[5])
          })).filter(c => [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite))
            .sort((a, b) => a.time - b.time);
          const body = { ok: true, mint, pool, tf, candles };
          ohlcvCache.set(cacheKey, { at: Date.now(), body });
          while (ohlcvCache.size > 60) ohlcvCache.delete(ohlcvCache.keys().next().value);
          return json(body);
        } catch (error) {
          return json({ error: "Chart data failed: " + String(error?.message || error) }, 503);
        }
      }
      // Summary of closed paper trades: shows which exit rule makes or loses money.
      if (url.pathname === "/api/analysis" && request.method === "GET") {
        const closed = (await readState(env)).trades.filter(t => t.sold);
        const group = (title, key, edges) => {
          const rows = [];
          for (let i = 0; i <= edges.length; i++) {
            const lo = i ? edges[i - 1] : -Infinity, hi = i < edges.length ? edges[i] : Infinity;
            const pnls = closed.filter(t => t.entry?.[key] != null && t.entry[key] >= lo && t.entry[key] < hi)
              .map(t => Number(t.saleValue || 0) - Number(t.amount || 5));
            if (!pnls.length) continue;
            const sum = pnls.reduce((x, y) => x + y, 0);
            rows.push({
              label: !i ? "< " + hi : i === edges.length ? "≥ " + lo : lo + " – " + hi,
              n: pnls.length, winRatePct: Math.round(pnls.filter(v => v > 0).length / pnls.length * 100),
              avg: Number((sum / pnls.length).toFixed(2)), pnl: Number(sum.toFixed(2))
            });
          }
          return { title, rows };
        };
        return json({ ok: true, closed: closed.length, features: {
          liq: group("Liquidity $", "liq", [10000, 25000, 100000]),
          vol24: group("Volume 24h $", "vol24", [10000, 100000]),
          ageMin: group("Age (min)", "ageMin", [30, 60, 1440]),
          h1: group("1h change %", "h1", [0, 25, 75]),
          rug: group("RugCheck score", "rug", [500, 1500]),
          top10: group("Top-10 %", "top10", [30, 45])
        } });
      }
      if (url.pathname === "/api/stats" && request.method === "GET") {
        const st = await readState(env);
        const closed = st.trades.filter(t => t.sold);
        const byReason = {};
        let wins = 0, pnl = 0;
        for (const t of closed) {
          const p = Number(t.saleValue || 0) - Number(t.amount || 5);
          pnl += p; if (p > 0) wins++;
          const k = t.sellReason || "legacy";
          const r = byReason[k] || (byReason[k] = { n: 0, pnl: 0 });
          r.n++; r.pnl = Number((r.pnl + p).toFixed(2));
        }
        return json({
          ok: true, closed: closed.length, open: st.trades.length - closed.length,
          winRatePct: closed.length ? Number((wins / closed.length * 100).toFixed(1)) : null,
          totalPnlUsd: Number(pnl.toFixed(2)),
          avgPnlUsd: closed.length ? Number((pnl / closed.length).toFixed(3)) : null,
          byReason
        });
      }
      if (url.pathname === "/api/state" && request.method === "GET") return json(await readState(env));
      // State mutations are limited to validated paper-buy and automation routes.
      if (url.pathname === "/api/paper-buy" && request.method === "POST") {
        try {
          const body = await request.json();
          const mint = String(body.mint || "").trim();
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return json({ error: "ئادرەسی کۆین دروست نییە" }, 400);
          const state = await readState(env);
          if (state.balance < 5) return json({ error: "باڵانسی دیمۆ بۆ کڕینی $5 بەس نییە" }, 409);
          if (state.trades.filter(t => !t.sold).length >= MAX_OPEN_POSITIONS) return json({ error: "زۆرترین ژمارەی پۆزیشنی کراوە " + MAX_OPEN_POSITIONS + " دانەیە" }, 409);
          if (state.trades.some(t => t.mint === mint)) return json({ error: "ئەم کۆینە پێشتر لە تاقیکردنەوەدا کڕدراوە" }, 409);
          const result = await inspectMint(mint, env);
          if (!result.ok) return json({ error: "کڕینی دیمۆ ڕێگەپێنەدرا؛ پشکنینی سەلامەتی تێنەپەڕاند: " + result.reasons.join("؛ "), reasons: result.reasons }, 409);
          state.balance = Number((state.balance - 5).toFixed(2));
          const fillPrice = result.price * (1 + SLIPPAGE_PCT / 100); // simulated slippage on buy
          const trade = {
            mint, name: result.market?.baseToken?.name || "Unknown token",
            symbol: result.market?.baseToken?.symbol || "",
            imageUrl: result.market?.imageUrl || result.market?.info?.imageUrl || null,
            amount: 5, buyPrice: fillPrice, quotedPrice: result.price, currentPrice: result.price,
            peakPrice: fillPrice, lastPriceAt: new Date().toISOString(),
            tokens: 5 / fillPrice, sold: false, boughtAt: new Date().toISOString(),
            mode: "paper", riskChecks: "passed", entry: entryFeatures(result)
          };
          state.trades.push(trade);
          await saveState(env, state);
          return json({ ok: true, trade, state });
        } catch (error) {
          return json({ error: "کڕینی دیمۆ سەرکەوتوو نەبوو: " + String(error?.message || error) }, 503);
        }
      }
      // Manual buy-more / sell of one open PAPER position (virtual money only).
      if (url.pathname === "/api/paper-trade" && request.method === "POST") {
        try {
          const body = await request.json();
          const mint = String(body.mint || "").trim(), side = body.side;
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || (side !== "buy" && side !== "sell")) return json({ error: "داواکاری دروست نییە" }, 400);
          let price = 0, inspected = null;
          if (side === "buy") {
            inspected = await inspectMint(mint, env); // same safety checks as any paper buy
            if (!inspected.ok) return json({ error: "کڕین ڕێگەپێنەدرا: " + inspected.reasons.join("؛ ") }, 409);
            price = Number(inspected.price);
          } else {
            const response = await fetch("https://lite-api.jup.ag/price/v3?ids=" + mint, { signal: AbortSignal.timeout(8000) });
            if (response.ok) price = Number((await response.json())?.[mint]?.usdPrice);
          }
          if (!(price > 0)) return json({ error: "نرخی ئێستا بەردەست نییە؛ دووبارە تاقی بکەرەوە" }, 503);
          const state = await readState(env);
          const trade = state.trades.find(t => t.mint === mint && !t.sold);
          if (!trade) return json({ error: "ئەم مامەڵەیە کراوە نییە" }, 409);
          let cash;
          if (side === "sell") {
            const sellPrice = price * (1 - SLIPPAGE_PCT / 100);
            cash = Number((Number(trade.tokens) * sellPrice).toFixed(2));
            Object.assign(trade, { sold: true, sellPrice, saleValue: cash, sellReason: "فرۆشتنی دەستی", soldAt: new Date().toISOString(), currentPrice: price });
          } else {
            if (state.balance < TREND_BET) return json({ error: "باڵانس بەس نییە؛ پێویستە $" + TREND_BET }, 409);
            cash = -TREND_BET;
            const fillPrice = price * (1 + SLIPPAGE_PCT / 100);
            const quoted = Number(trade.quotedPrice) || Number(trade.buyPrice);
            const amount = Number(trade.amount) + TREND_BET;
            trade.quotedPrice = amount / (Number(trade.amount) / quoted + TREND_BET / price);
            trade.tokens = Number(trade.tokens) + TREND_BET / fillPrice;
            trade.amount = amount;
            trade.buyPrice = amount / trade.tokens;
            trade.currentPrice = price;
            trade.peakPrice = Math.max(price, trade.buyPrice);
          }
          state.balance = Number((state.balance + cash).toFixed(2));
          trade.manualCash = Number((Number(trade.manualCash || 0) + cash).toFixed(2));
          trade.manualAt = new Date().toISOString();
          await saveState(env, state);
          return json({ ok: true, state });
        } catch (error) {
          return json({ error: "سەرکەوتوو نەبوو: " + String(error?.message || error) }, 503);
        }
      }
      // Reset the PAPER bot only (never touches the real bot).
      //   mode "history" (default): delete closed trades, keep open positions and balance.
      //   mode "all": delete every trade, scan history, and put the balance back to $100.
      // Also reachable as /api/clear-closed-trades (old name, history mode).
      if ((url.pathname === "/api/reset-paper" || url.pathname === "/api/clear-closed-trades") && request.method === "POST") {
        try {
          let mode = "history";
          if (url.pathname === "/api/reset-paper") {
            const body = await request.json().catch(() => ({}));
            if (body && body.mode === "all") mode = "all";
          }
          const state = await readState(env);
          const before = state.trades.length;
          if (mode === "all") {
            state.trades = [];
            state.balance = 100;
            state.scannedMints = [];
            state.deferredMints = [];
            state.pendingMints = [];
            state.lastScanReport = [];
            state.lastScanData = null;
          } else {
            state.trades = state.trades.filter(trade => !trade.sold);
          }
          const removed = before - state.trades.length;
          state.resetEpoch = Number(state.resetEpoch || 0) + 1;
          state.lastResetMode = mode;
          state.lastResetAt = new Date().toISOString();
          await saveState(env, state);
          return json({ ok: true, mode, removed, balance: state.balance, state });
        } catch {
          return json({ error: "نەتوانرا مێژووی بۆتی خەیاڵی ڕیسێت بکرێت" }, 500);
        }
      }
      if (url.pathname === "/api/automation" && request.method === "POST") {
        try {
          const body = await request.json();
          const state = await readState(env);
          if (typeof body.enabled === "boolean") state.autoEnabled = body.enabled;
          if (typeof body.paused === "boolean") state.paused = body.paused;
          await saveState(env, state);
          return json({ ok: true, state });
        } catch { return json({ error: "Invalid settings" }, 400); }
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
    const isHtml = (assetResponse.headers.get("Content-Type") || "").includes("text/html");
    if (assetResponse.ok && (isDashboardHtml || isHtml)) {
      const html = await assetResponse.text();
      return new Response(html, {
        status: assetResponse.status,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          "Pragma": "no-cache",
          "X-Solana-Smart-Bot-Build": BUILD_ID,
          "Content-Security-Policy": await dashboardCsp(html, isDashboardHtml ? "'none'" : "'self'"),
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer"
        }
      });
    }

    const assetHeaders = new Headers(assetResponse.headers);
    assetHeaders.set("X-Solana-Smart-Bot-Build", BUILD_ID);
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
      const state = await readState(env);
      let loadedEpoch = Number(state.resetEpoch || 0);
      const epochAtStart = loadedEpoch;
      // The run lasts ~50s. Before EVERY save, pull in what the owner did meanwhile
      // (stop/start toggles, manual paper buys, history resets) so the cron never
      // overwrites it with its stale copy of the state.
      const mergeLatest = async () => {
        const latest = await readState(env);
        state.autoEnabled = latest.autoEnabled;
        state.paused = latest.paused;
        if (Number(latest.resetEpoch || 0) !== loadedEpoch) {
          loadedEpoch = Number(latest.resetEpoch || 0);
          state.resetEpoch = latest.resetEpoch;
          state.lastResetMode = latest.lastResetMode;
          state.lastResetAt = latest.lastResetAt;
          if (latest.lastResetMode === "all") {
            state.trades = latest.trades;
            state.balance = latest.balance;
            state.scannedMints = latest.scannedMints;
            state.deferredMints = latest.deferredMints;
            state.pendingMints = latest.pendingMints;
            state.lastScanReport = [];
            state.lastScanData = null;
            return;
          }
          const resetAt = Date.parse(latest.lastResetAt || "") || 0;
          state.trades = state.trades.filter(t => !(t.sold && (Date.parse(t.soldAt || "") || 0) <= resetAt));
        }
        adoptManualTrades(state, latest);
        const have = new Set(state.trades.map(t => t.mint + "|" + t.boughtAt));
        let added = 0;
        for (const trade of latest.trades) {
          if (!trade.sold && !have.has(trade.mint + "|" + trade.boughtAt)) {
            state.trades.push(trade);
            added += Number(trade.amount) || 5;
          }
        }
        if (added) state.balance = Number((state.balance - added).toFixed(2));
      };
      // Only meaningful changes are persisted (KV writes are limited); prices are
      // served live by /api/live and /api/market-prices.
      const signature = s => JSON.stringify([
        s.balance, s.trades.length, s.trades.filter(t => t.sold).length,
        s.scannedMints.length, s.pendingMints.length, s.deferredMints.length,
        s.autoEnabled, s.paused,
        // The queue length stays constant when 3 mints leave and 3 join, so compare the contents too;
        // otherwise progress is only saved every 5 minutes and the same mints are inspected again.
        s.pendingMints.join(), (s.lastScanReport || []).map(r => r.mint).join()
      ]);
      const before = signature(state);
      let sold = 0;
      let refreshWarning = "";
      let buyMessage = "";
      let buyWarning = "";
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const priceTick = async () => {
        try {
          sold += await refreshTrades(state, env);
          refreshWarning = "";
        } catch (error) {
          refreshWarning = String(error?.message || error);
          console.error("Trade refresh warning", { error: refreshWarning });
        }
      };

      // A temporary price-refresh failure must not prevent discovery and paper buys.
      await priceTick();
      try {
        buyMessage = await autoBuy(state, env);
      } catch (error) {
        buyWarning = String(error?.message || error);
        console.error("Auto-buy warning", { error: buyWarning, durationMs: Date.now() - startedAt });
      }

      // Save fresh paper buys right away (not only at the end of the ~50 s run) so live-worker.js can
      // mirror them as real buys within seconds instead of at the end of the run.
      if (state.trades.some(t => !t.sold && Date.parse(t.boughtAt) >= startedAt - 5000)) {
        try { await mergeLatest(); await saveState(env, state); }
        catch (error) { console.warn("early state save failed", String(error?.message || error)); }
      }

      // Fast take-profit / stop-loss checks: one cron run (every minute) re-checks
      // open positions every ~5 seconds. Stops before the next cron run starts so
      // two runs never overlap.
      const TICK_MS = 5000, MAX_RUN_MS = 48000;
      while (Date.now() - startedAt + TICK_MS < MAX_RUN_MS && state.trades.some(t => !t.sold)) {
        await sleep(TICK_MS);
        await priceTick();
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

      const lastSave = state.updatedAt ? Date.parse(state.updatedAt) : 0;
      await mergeLatest();
      const changed = signature(state) !== before || Number(state.resetEpoch || 0) !== epochAtStart;
      if (changed || Date.now() - lastSave > 5 * 60 * 1000) {
        await saveState(env, state);
      }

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
