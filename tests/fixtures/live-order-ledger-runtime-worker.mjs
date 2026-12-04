import { LiveOrderLedgerObject } from "../../live-order-ledger-object.js";

export class TestableLiveOrderLedgerObject extends LiveOrderLedgerObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/__test/seed") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      if (!body || typeof body.orderId !== "string" || !body.entry ||
          typeof body.entry !== "object" || Array.isArray(body.entry)) {
        return new Response("Invalid test seed", { status: 400 });
      }
      await this.ctx.storage.put("live-order:" + body.orderId, body.entry);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/read") {
      if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
      const orderId = url.searchParams.get("orderId");
      const entry = await this.ctx.storage.get("live-order:" + orderId);
      return new Response(JSON.stringify(entry ?? null), {
        headers: { "Content-Type": "application/json" }
      });
    }
    return super.fetch(request);
  }
}

export default {
  async fetch(request, env) {
    const id = env.LIVE_ORDER_LEDGER.idFromName("runtime-test-entrypoint");
    return env.LIVE_ORDER_LEDGER.get(id).fetch(request);
  }
};
