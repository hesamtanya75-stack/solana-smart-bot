// Staging-only safety wrapper for new-bot-design.
// Only the authenticated, read-only /live/status endpoint is enabled for the dashboard wallet display.
// All live trading, wallet mutation, send, and /api/live endpoints remain blocked.
// All other requests are delegated to the unchanged base worker.js.
// The only scheduled handler below is an isolated monitor-only Paper heartbeat; it never calls live-worker scheduled().
import base from "./worker.js";
import { paperBotScheduled } from "./paper-bot.js";
import { paperWatchApi, paperWatchScheduled } from "./paper-watch.js";
import { limitedLogin } from "./login-limiter.js";
export { LoginLimiter } from "./login-limiter.js";
import { liveStatus, liveSweep } from "./live-trading.js";
// Real trading is PREPARED BUT OFF: nothing under /live/ (except status) exists unless the owner sets LIVE_TRADING=on.
import { handleLive } from "./live-worker.js";
export { LiveGuard } from "./live-trading.js";
import programManifest from "./program-manifest.js";
import { labStub } from "./strategy-lab.js";
import { okxStatus } from "./okx.js";
export { StrategyLab } from "./strategy-lab.js";


// Isolated Paper Trading control plane. This engine is monitor-only until
// server-side market validation is independently implemented and tested.
// paper-bot.js runs the paper-only worker.js scheduler; no wallet, signing, or live APIs.
const PAPER_PREFIX = "paper:v1:";
const PAPER_STATE_KEY = PAPER_PREFIX + "state";
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});
async function paperSession(request, env) {
  const match = (request.headers.get("Authorization") || "").match(/^Bearer ([0-9a-f-]{36})$/i);
  if (!match || !env?.BOT_STATE) return false;
  const session = await env.BOT_STATE.get("session:" + match[1], "json");
  return !!session && Number.isFinite(Number(session.expiresAt)) && Number(session.expiresAt) > Date.now();
}
async function getPaperState(env) {
  return await env.BOT_STATE.get(PAPER_STATE_KEY, "json") || {
    enabled: false, mode: "monitor-only", failClosed: true,
    tradingEnabled: false, balance: 100, trades: [], lastRunAt: null
  };
}
async function paperApi(request, env, path) {
  if (!await paperSession(request, env)) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  if (path === "/api/paper/watch") return paperWatchApi(request, env);
  if (request.method === "GET" && path === "/api/paper/status") {
    return jsonResponse({ ok: true, state: await getPaperState(env) });
  }
  if (request.method === "POST" && path === "/api/paper/start") {
    const state = await getPaperState(env);
    state.enabled = true;
    state.mode = "monitor-only";
    state.failClosed = true;
    state.tradingEnabled = false;
    state.updatedAt = new Date().toISOString();
    await env.BOT_STATE.put(PAPER_STATE_KEY, JSON.stringify(state));
    return jsonResponse({ ok: true, state });
  }
  if (request.method === "POST" && path === "/api/paper/stop") {
    const state = await getPaperState(env);
    state.enabled = false;
    state.updatedAt = new Date().toISOString();
    await env.BOT_STATE.put(PAPER_STATE_KEY, JSON.stringify(state));
    return jsonResponse({ ok: true, state });
  }
  if (request.method === "POST" && path === "/api/paper/reset") {
    const state = {
      enabled: false, mode: "monitor-only", failClosed: true,
      tradingEnabled: false, balance: 100, trades: [], lastRunAt: null,
      updatedAt: new Date().toISOString()
    };
    await env.BOT_STATE.put(PAPER_STATE_KEY, JSON.stringify(state));
    return jsonResponse({ ok: true, state });
  }
  return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
}
async function paperScheduled(env) {
  if (!env?.BOT_STATE) return;
  const state = await getPaperState(env);
  if (!state.enabled) return;
  // Heartbeat only. No discovery, simulated orders, wallet access, or live calls.
  state.lastRunAt = new Date().toISOString();
  state.failClosed = true;
  state.tradingEnabled = false;
  await env.BOT_STATE.put(PAPER_STATE_KEY, JSON.stringify(state));
}

const blocked = new Set(["/api/live"]);
const blockedPrefixes = ["/api/live/"];

function disabledResponse() {
  return new Response(JSON.stringify({
    ok: false,
    error: "This endpoint is disabled in staging."
  }), {
    status: 404,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

async function readOnlyLiveStatus(request, env) {
  const match = (request.headers.get("Authorization") || "").match(/^Bearer ([0-9a-f-]{36})$/i);
  if (!match || !env?.BOT_STATE) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  }
  const session = await env.BOT_STATE.get("session:" + match[1], "json");
  if (!session || !Number.isFinite(Number(session.expiresAt)) || Number(session.expiresAt) <= Date.now()) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  }
  try {
    return new Response(JSON.stringify({ ok: true, ...(await liveStatus(env)) }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: String(error?.message || error).slice(0, 200) }), {
      status: 503,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    // Staging-only session inventory and revocation. Never exposes bearer tokens.
    if (path === "/api/profile/sessions" && (request.method === "GET" || request.method === "DELETE")) {
      const match = (request.headers.get("Authorization") || "").match(/^Bearer ([0-9a-f-]{36})$/i);
      if (!match || !env?.BOT_STATE) return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
      const currentId = match[1];
      const current = await env.BOT_STATE.get("session:" + currentId, "json");
      if (!current || !Number.isFinite(Number(current.expiresAt)) || Number(current.expiresAt) <= Date.now()) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
      }
      if (request.method === "DELETE") {
        let body = {};
        try { body = await request.json(); } catch {}
        const target = String(body.sessionId || "");
        if (!/^[0-9a-f-]{36}$/i.test(target)) return new Response(JSON.stringify({ error: "Invalid session" }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
        if (target === currentId) return new Response(JSON.stringify({ error: "Use sign out to revoke the current session." }), { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
        await env.BOT_STATE.delete("session:" + target);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
      }
      const sessions = [];
      let cursor;
      do {
        const page = await env.BOT_STATE.list({ prefix: "session:", limit: 100, ...(cursor ? { cursor } : {}) });
        for (const key of page.keys || []) {
          const id = key.name.slice("session:".length);
          if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
          const value = await env.BOT_STATE.get(key.name, "json");
          if (!value || !Number.isFinite(Number(value.expiresAt)) || Number(value.expiresAt) <= Date.now()) continue;
          sessions.push({ sessionId: id, expiresAt: Number(value.expiresAt), current: id === currentId });
        }
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor && sessions.length < 500);
      sessions.sort((a, b) => Number(b.current) - Number(a.current) || a.expiresAt - b.expiresAt);
      return new Response(JSON.stringify({ ok: true, sessions }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (path === "/api/paper/status" || path === "/api/paper/start" || path === "/api/paper/stop" || path === "/api/paper/reset" || path === "/api/paper/watch") {
      return paperApi(request, env, path);
    }
    if (path === "/api/okx") {
      // Read-only OKX check: balances and a price quote, never an order.
      if (request.method !== "GET") return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
      if (!await paperSession(request, env)) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
      return jsonResponse({ ok: true, ...(await okxStatus(env)) });
    }
    if (path === "/api/lab") {
      if (request.method !== "GET") return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
      if (!await paperSession(request, env)) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
      const lab = labStub(env);
      if (!lab) return jsonResponse({ ok: false, error: "STRATEGY_LAB binding missing" }, 503);
      return jsonResponse({ ok: true, ...(await (await lab.fetch("https://lab/status")).json()) });
    }
    if (env.LIVE_TRADING === "on" && path.startsWith("/live/")) {
      return handleLive(request, env, path);
    }
    if (path === "/live/status" && request.method === "GET") {
      return readOnlyLiveStatus(request, env);
    }
    if (path === "/api/v29/status") {
      if (request.method !== "GET") {
        return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
      }
      if (!await paperSession(request, env)) {
        return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
      }
      // Read-only snapshot of the checked-in V29 manifest. This endpoint
      // never reads or changes live settings, wallets, signatures, or orders.
      const manifest = programManifest.getProgramManifest();
      const entries = manifest.entries.map(entry => ({
        name: entry.name,
        programId: entry.programId,
        evidenceScope: entry.evidenceScope || "UNVERIFIED",
        executionApproved: entry.executionApproved === true,
        poolIdentityVerified: entry.poolIdentityVerified === true,
        transactionTimeStateVerified: entry.transactionTimeStateVerified === true,
        blocker: entry.blocker || "No explicit verification record; remain fail-closed."
      }));
      const jupiter = manifest.entries.find(entry => entry.name === "Jupiter Aggregator V6");
      const token2022 = manifest.entries.find(entry => entry.name === "Token-2022 Program");
      return jsonResponse({
        ok: true,
        source: "checked-in-v29-program-manifest",
        manifestVersion: manifest.version,
        manifestStatus: manifest.status,
        failClosed: true,
        liveTradingEnabled: false,
        signingEnabled: false,
        submissionEnabled: false,
        executionApproval: "BLOCKED",
        executionApprovalGranted: false,
        approvedProgramCount: entries.filter(entry => entry.executionApproved).length,
        programCount: entries.length,
        transactionTimeEvidence: manifest.transactionBlockTimeEvidence,
        jupiter: {
          minimumOutputVerified: jupiter?.minimumOutputVerified === true,
          token2022FeeSemanticsVerified: jupiter?.token2022FeeSemanticsVerified === true,
          poolIdentityVerified: jupiter?.poolIdentityVerified === true
        },
        token2022: {
          minimumOutputVerified: token2022?.minimumOutputVerified === true,
          token2022FeeSemanticsVerified: token2022?.token2022FeeSemanticsVerified === true
        },
        entries
      });
    }
    if (blocked.has(path) || blockedPrefixes.some(prefix => path.startsWith(prefix)) || path === "/live" || path.startsWith("/live/")) {
      return disabledResponse();
    }
    return limitedLogin(request, env, () => base.fetch(request, env, ctx));
  },
  async scheduled(controller, env, ctx) {
    // Automatic exits for real positions (stop-loss / take-profit / max hold). Does nothing without a wallet key.
    // It runs even when LIVE_TRADING is switched off again, so an open position is never left unwatched.
    if (env.LIVE_WALLET_KEY && env.LIVE_GUARD && ctx?.waitUntil) {
      ctx.waitUntil((async () => {
        for (let i = 0; i < 5; i++) {
          await liveSweep(env).catch(e => console.error("live sweep failed", e?.message));
          if (i < 4) await new Promise(resolve => setTimeout(resolve, 10000));
        }
      })());
    }
    // Paper-only strategy lab; a failure here must not stop the paper bot.
    const lab = labStub(env);
    if (lab && ctx?.waitUntil) ctx.waitUntil(lab.fetch("https://lab/tick").catch(e => console.error("lab failed", e?.message)));
    await paperScheduled(env);
    await paperWatchScheduled(env).catch(e => console.error("paper watch failed", e?.message));
    // Server-side paper buying and selling; paper only, never live-worker.
    if (ctx?.waitUntil) await paperBotScheduled(controller, env, ctx);
  }
};
