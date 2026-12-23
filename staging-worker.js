// Staging-only safety wrapper for new-bot-design.
// Live wallet endpoints and the /api/live endpoint are deliberately blocked here.
// All other requests are delegated to the unchanged base worker.js.
// No scheduled() handler is exported; staging has no Cron trigger.
import base from "./worker.js";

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

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (blocked.has(path) || blockedPrefixes.some(prefix => path.startsWith(prefix)) || path === "/live" || path.startsWith("/live/")) {
      return disabledResponse();
    }
    return base.fetch(request, env, ctx);
  }
};
