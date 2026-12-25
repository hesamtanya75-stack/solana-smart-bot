// Atomic per-IP login limiter: a Durable Object handles one reservation at a time.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export class LoginLimiter {
  constructor(state) { this.state = state; }
  async fetch(request) {
    if (request.method === "DELETE") {
      await this.state.storage.deleteAll();
      return new Response("ok");
    }
    const allowed = await this.state.storage.transaction(async tx => {
      const now = Date.now();
      let entry = await tx.get("entry");
      if (!entry || now - entry.start >= WINDOW_MS) entry = { start: now, count: 0 };
      if (entry.count >= MAX_ATTEMPTS) return false;
      entry.count += 1;
      await tx.put("entry", entry);
      return true;
    });
    return new Response(null, { status: allowed ? 204 : 429 });
  }
}

export async function limitedLogin(request, env, next) {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST" || (path !== "/api/login" && path !== "/api/login/totp")) return next();
  const reply = (error, status) => new Response(JSON.stringify({ error }), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
  let stub;
  try {
    const key = path + ":" + (request.headers.get("CF-Connecting-IP") || "unknown");
    stub = env.LOGIN_LIMITER.get(env.LOGIN_LIMITER.idFromName(key));
    const check = await stub.fetch("https://limiter/", { method: "POST" });
    if (check.status === 429) return reply("زۆر هەوڵی چوونەژوورەوە دراوە؛ ١٥ خولەک چاوەڕێ بکە.", 429);
    if (check.status !== 204) throw new Error("limiter status " + check.status);
  } catch {
    return reply("چوونەژوورەوە کاتییەن بەردەست نییە.", 503); // fail closed
  }
  const response = await next();
  if (response.ok) await stub.fetch("https://limiter/", { method: "DELETE" }).catch(() => {});
  return response;
}
