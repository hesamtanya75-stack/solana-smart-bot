import { LiveOrderLedgerObject } from "../../live-order-ledger-object.js";
import { LiveOrderLedger } from "../../live-order-ledger.js";
import { sealLedgerEntry } from "../../live-order-ledger-integrity.js";
import { LiveOrderBudgetLedger } from "../../live-order-budget-ledger.js";
import { OrderBudgetCoordinator } from "../../order-budget-coordinator.js";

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
    } else if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "atomic-budget-abort-order-write") {
      const storage = {
        get: (...args) => ctx.storage.get(...args),
        transaction: callback => ctx.storage.transaction(txn => callback({
          get: key => txn.get(key),
          put: async (key, value) => {
            if (key.startsWith("live-order:") && value?.record?.status === "failed") {
              throw new Error("simulated terminal order write failure");
            }
            return txn.put(key, value);
          },
          list: options => txn.list(options)
        }))
      };
      this.budgetLedger = new LiveOrderBudgetLedger(storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
      });
      this.ledger = new LiveOrderLedger(storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        budgetLedger: this.budgetLedger,
        requireBudgetLedger: true,
        reconciliationCooldownMs: 0,
        reconcileSignature: async signature => ({
          signature,
          outcome: "failed",
          observedAt: Date.now(),
          slot: 99,
          chainError: { InstructionError: [0, "Custom"] }
        })
      });
    } else if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "atomic-budget-confirmed") {
      this.ledger = new LiveOrderLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        budgetLedger: this.budgetLedger,
        reconciliationCooldownMs: 0,
        reconcileSignature: async signature => ({
          signature,
          outcome: "confirmed",
          observedAt: Date.now(),
          slot: 99,
          transaction: {
            slot: 99,
            transaction: {
              signatures: [signature],
              message: { accountKeys: [
                { pubkey: "11111111111111111111111111111111", signer: true },
                { pubkey: "So11111111111111111111111111111111111111112", signer: false },
                { pubkey: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", signer: false }
              ] }
            },
            meta: {
              err: null,
              fee: 5000,
              preTokenBalances: [
                { accountIndex: 1, mint: "So11111111111111111111111111111111111111112", owner: "11111111111111111111111111111111", uiTokenAmount: { amount: "5000", decimals: 9 } },
                { accountIndex: 2, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: "11111111111111111111111111111111", uiTokenAmount: { amount: "100", decimals: 6 } }
              ],
              postTokenBalances: [
                { accountIndex: 1, mint: "So11111111111111111111111111111111111111112", owner: "11111111111111111111111111111111", uiTokenAmount: { amount: "4000", decimals: 9 } },
                { accountIndex: 2, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: "11111111111111111111111111111111", uiTokenAmount: { amount: "2600", decimals: 6 } }
              ]
            }
          }
        })
      });
    } else if (env.LIVE_ORDER_RUNTIME_TEST_RECONCILER === "atomic-budget-fail") {
      this.ledger = new LiveOrderLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        budgetLedger: this.budgetLedger,
        reconciliationCooldownMs: 0,
        reconcileSignature: async signature => ({
          signature,
          outcome: "failed",
          observedAt: Date.now(),
          slot: 99,
          chainError: { InstructionError: [0, "Custom"] }
        })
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
      const signature = body.entry.record?.signature;
      await this.ctx.storage.transaction(async txn => {
        await txn.put("live-order:" + body.orderId, authenticated);
        if (typeof signature === "string") {
          const claim = await sealLedgerEntry(
            { signature, orderId: body.orderId },
            this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
          );
          await txn.put("live-order-signature:" + signature, claim);
        }
      });
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/seed-legacy") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      if (!body || typeof body.orderId !== "string" || !body.entry ||
          typeof body.entry !== "object" || Array.isArray(body.entry)) {
        return new Response("Invalid legacy test seed", { status: 400 });
      }
      const authenticated = body.entry.integrity
        ? body.entry
        : await sealLedgerEntry(body.entry, this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET);
      await this.ctx.storage.put("live-order:" + body.orderId, authenticated);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/submit") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      if (!body || typeof body.orderId !== "string" || typeof body.signature !== "string" ||
          !body.settlementBinding || typeof body.settlementBinding !== "object") {
        return new Response(JSON.stringify({ ok: false, reason: "Invalid test submission" }), { status: 400 });
      }
      const created = await this.ledger.create({
        orderId: body.orderId,
        status: "created",
        createdAt: Date.now()
      }, "f".repeat(64));
      if (!created.ok) return new Response(JSON.stringify(created), { status: 409 });
      const validated = await this.ledger.transition(body.orderId, created.version, "validated");
      if (!validated.ok) return new Response(JSON.stringify(validated), { status: 409 });
      const submitted = await this.ledger.transition(body.orderId, validated.version, "submitted", {
        signature: body.signature,
        settlementBinding: body.settlementBinding
      });
      return new Response(JSON.stringify(submitted), {
        status: submitted.ok ? 200 : 409,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/read-signature") {
      const signature = url.searchParams.get("signature");
      const claim = await this.ctx.storage.get("live-order-signature:" + signature);
      return new Response(JSON.stringify(claim ?? null), {
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/tamper-signature") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      const key = "live-order-signature:" + body.signature;
      const claim = await this.ctx.storage.get(key);
      if (!claim) return new Response(JSON.stringify({ ok: false }), { status: 404 });
      await this.ctx.storage.put(key, { ...claim, orderId: body.orderId });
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
    if (url.pathname === "/__test/seed-wallet-proof") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      if (!body || typeof body.owner !== "string" || !body.proof ||
          typeof body.proof !== "object" || Array.isArray(body.proof) ||
          body.proof.owner !== body.owner) {
        return new Response("Invalid test wallet proof", { status: 400 });
      }
      const authenticated = await sealLedgerEntry(
        body.proof, this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
      );
      await this.ctx.storage.put("wallet-ownership-proof:v1:" + body.owner, authenticated);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/order-budget-reserve") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      try {
        const body = await request.json();
        const orderLedger = new LiveOrderLedger(this.ctx.storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const budgetLedger = new LiveOrderBudgetLedger(this.ctx.storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const coordinator = new OrderBudgetCoordinator(this.ctx.storage, {
          orderLedger, budgetLedger
        });
        const result = await coordinator.reserveOrder(body);
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 409,
          headers: { "Content-Type": "application/json" }
        });
      } catch {
        return new Response(JSON.stringify({ ok: false, reason: "Coordinator failed closed" }), {
          status: 503,
          headers: { "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/__test/order-budget-recover-abort") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      try {
        const storage = {
          get: (...args) => this.ctx.storage.get(...args),
          transaction: callback => this.ctx.storage.transaction(txn => callback({
            get: key => txn.get(key),
            list: options => txn.list(options),
            put: async (key, value) => {
              if (key.startsWith("live-order:") && value?.record?.status === "rejected") {
                throw new Error("simulated order cancellation write failure");
              }
              return txn.put(key, value);
            }
          }))
        };
        const orderLedger = new LiveOrderLedger(storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const budgetLedger = new LiveOrderBudgetLedger(storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const coordinator = new OrderBudgetCoordinator(storage, { orderLedger, budgetLedger });
        const result = await coordinator.recoverExpiredReservations();
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 409,
          headers: { "Content-Type": "application/json" }
        });
      } catch {
        return new Response(JSON.stringify({ ok: false, reason: "Injected recovery failure" }), {
          status: 503, headers: { "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/__test/order-budget-recover") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      try {
        const orderLedger = new LiveOrderLedger(this.ctx.storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const budgetLedger = new LiveOrderBudgetLedger(this.ctx.storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const coordinator = new OrderBudgetCoordinator(this.ctx.storage, { orderLedger, budgetLedger });
        const result = await coordinator.recoverExpiredReservations();
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 409,
          headers: { "Content-Type": "application/json" }
        });
      } catch {
        return new Response(JSON.stringify({ ok: false, reason: "Reservation recovery failed closed" }), {
          status: 503, headers: { "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/__test/order-budget-cancel") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      try {
        const body = await request.json();
        const orderLedger = new LiveOrderLedger(this.ctx.storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const budgetLedger = new LiveOrderBudgetLedger(this.ctx.storage, {
          integritySecret: this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
        });
        const coordinator = new OrderBudgetCoordinator(this.ctx.storage, { orderLedger, budgetLedger });
        const result = await coordinator.cancelOrder(body);
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 409,
          headers: { "Content-Type": "application/json" }
        });
      } catch {
        return new Response(JSON.stringify({ ok: false, reason: "Reservation cancellation failed closed" }), {
          status: 503, headers: { "Content-Type": "application/json" }
        });
      }
    }
    if (url.pathname === "/__test/seed-budget") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      if (!body || typeof body.orderId !== "string" || !body.reservation || !body.state) {
        return new Response("Invalid budget seed", { status: 400 });
      }
      const reservation = await sealLedgerEntry(body.reservation, this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET);
      const state = await sealLedgerEntry(body.state, this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET);
      await this.ctx.storage.transaction(async txn => {
        await txn.put("live-budget:reservation:" + body.orderId, reservation);
        await txn.put("live-budget:state", state);
      });
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.pathname === "/__test/corrupt-budget-reservation") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = await request.json();
      if (!body || typeof body.orderId !== "string") return new Response("Invalid reservation ID", { status: 400 });
      await this.ctx.storage.put("live-budget:reservation:" + body.orderId, { id: body.orderId, status: "reserved" });
      return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
    }
    if (url.pathname === "/__test/order-budget-read") {
      const orderId = url.searchParams.get("orderId");
      if (!orderId) return new Response("Missing order ID", { status: 400 });
      const order = await this.ctx.storage.get("live-order:" + orderId);
      const reservation = await this.ctx.storage.get("live-budget:reservation:" + orderId);
      const budgetState = await this.ctx.storage.get("live-budget:state");
      return new Response(JSON.stringify({ order: order ?? null, reservation: reservation ?? null, budgetState: budgetState ?? null }), {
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
