import base from "./worker.js";

const disabled = () => new Response(
  JSON.stringify({ ok: false, error: "Disabled in isolated staging: live endpoints are not available." }),
  { status: 404, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } }
);

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/api/live" || path.startsWith("/live/")) return disabled();
    return base.fetch(request, env, ctx);
  }
};
