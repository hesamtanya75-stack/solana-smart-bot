// Staging-only safety wrapper for new-bot-design.
// Only the authenticated, read-only /live/status endpoint is enabled for the dashboard wallet display.
// All live trading, wallet mutation, send, and /api/live endpoints remain blocked.
// All other requests are delegated to the unchanged base worker.js.
// No scheduled() handler is exported; staging has no Cron trigger.
import base from "./worker.js";
import { liveStatus } from "./live-trading.js";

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
    if (path === "/live/status" && request.method === "GET") {
      return readOnlyLiveStatus(request, env);
    }
    if (blocked.has(path) || blockedPrefixes.some(prefix => path.startsWith(prefix)) || path === "/live" || path.startsWith("/live/")) {
      return disabledResponse();
    }
    return base.fetch(request, env, ctx);
  }
};
