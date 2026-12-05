import { LiveOrderLedgerObject } from "../../live-order-ledger-object.js";
import { LiveOrderLedger } from "../../live-order-ledger.js";
import { sealLedgerEntry } from "../../live-order-ledger-integrity.js";

let reconciliationCalls = 0;

export class TestableLiveOrderLedgerObject extends LiveOrderLedgerObject {
  constructor(ctx, env) {
    super(ctx, env);
    if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "fail") {
      this.ledger = new LiveOrderLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        reconcileSignature: async () => {
          throw new Error("simulated local RPC timeout");
        }
      });
    } else if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "pending") {
      this.ledger = new LiveOrderLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        reconcileSignature: async signature => {
          reconciliationCalls += 1;
          return {
            signature,
            outcome: "pending",
            observedAt: Date.now()
          };
        }
      });
    } else if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "1") {
      this.ledger = new LiveOrderLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        reconcileSignature: async signature => {
          reconciliationCalls += 1;
          return {
            signature,
            outcome: "failed",
            observedAt: Date.now(),
            slot: 99,
            chainError: { InstructionError: [0, "Custom"] }
          };
        }
      });
    } else if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "atomic-recovery") {
      this.ledger = new LiveOrderLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        reconciliationCooldownMs: 0,
        reconcileSignature: async signature => {
          reconciliationCalls += 1;
          return {
            signature,
            outcome: "failed",
            observedAt: Date.now(),
            slot: 99,
            chainError: { InstructionError: [0, "Custom"] }
          };
        }
      });
    } else if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "atomic-fail-once") {
      let transactionCount = 0;
      let failFinalCommit = true;
      const storage = {
        get: (...args) => ctx.storage.get(...args),
        transaction: callback => ctx.storage.transaction(async txn => {
          const result = await callback(txn);
          transactionCount += 1;
          if (failFinalCommit && transactionCount === 2) {
            failFinalCommit = false;
            throw new Error("simulated crash before atomic settlement commit");
          }
          return result;
        })
      };
      this.ledger = new LiveOrderLedger(storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        reconciliationCooldownMs: 0,
        reconcileSignature: async signature => {
          reconciliationCalls += 1;
          return {
            signature,
            outcome: "failed",
            observedAt: Date.now(),
            slot: 99,
            chainError: { InstructionError: [0, "Custom"] }
          };
        }
      });
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/__test/seed") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      if (!body || typeof body.orderId !== "string" || !body.entry ||
          typeof body.entry !== "object" || Array.isArray(body.entry)) {
        return new Response("Invalid test seed", { status: 400 });
      }
      const authenticated = body.entry.integrity
        ? body.entry
        : await sealLedgerEntry(body.entry, this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET);
      await this.ctx.storage.put("live-order:" + body.orderId, authenticated);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/stats") {
      return new Response(JSON.stringify({ reconciliationCalls }), {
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
