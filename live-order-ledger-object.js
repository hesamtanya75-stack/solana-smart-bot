/**
 * Isolated SQLite Durable Object for verified evidence idempotency.
 * Internal Worker binding only; this object cannot sign or submit swaps.
 */
import { LiveOrderLedger } from "./live-order-ledger.js";
import { LiveOrderBudgetLedger } from "./live-order-budget-ledger.js";
import { WalletOwnershipChallengeLedger } from "./wallet-ownership-challenge-ledger.js";
import { reservePreparedEvidence } from "./live-order-evidence-reservation.js";
import { reconcileFinalizedSwapSettlement } from "./solana-swap-settlement.js";
import { resolveSolanaRpcEndpoints } from "./solana-rpc-config.js";
import { readBoundedRequestText } from "./bounded-request-body.js";
import { OrderBudgetCoordinator } from "./order-budget-coordinator.js";
import { resolveLiveOrderBudgetPolicy } from "./live-order-budget-policy.js";
import { validateOrderRecord } from "./live-order-lifecycle.js";

function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + canonicalJson(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

async function coordinatedRequestHash(record, budget) {
  const canonical = canonicalJson({ budget, record });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export class LiveOrderLedgerObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    const configuredRpc = resolveSolanaRpcEndpoints(env).endpoints.find(endpoint => !endpoint.fallback);
    this.budgetLedger = typeof env.LIVE_ORDER_EVIDENCE_HMAC_SECRET === "string" &&
      env.LIVE_ORDER_EVIDENCE_HMAC_SECRET.length >= 32
      ? new LiveOrderBudgetLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET
      }) : null;
    this.walletOwnershipLedger = typeof env.LIVE_ORDER_EVIDENCE_HMAC_SECRET === "string" &&
      env.LIVE_ORDER_EVIDENCE_HMAC_SECRET.length >= 32 &&
      typeof env.WALLET_OWNERSHIP_DOMAIN === "string" && env.WALLET_OWNERSHIP_DOMAIN.length > 0
      ? new WalletOwnershipChallengeLedger(ctx.storage, {
        integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
        domain: env.WALLET_OWNERSHIP_DOMAIN
      }) : null;
    this.ledger = new LiveOrderLedger(ctx.storage, {
      integritySecret: env.LIVE_ORDER_EVIDENCE_HMAC_SECRET,
      requireBudgetLedger: true,
      ...(this.budgetLedger ? { budgetLedger: this.budgetLedger } : {}),
      ...(configuredRpc ? {
        reconcileSignature: signature => reconcileFinalizedSwapSettlement({
          signature,
          rpcUrl: configuredRpc.url
        })
      } : {})
    });
    this.budgetPolicy = resolveLiveOrderBudgetPolicy(env);
    this.orderBudgetCoordinator = this.budgetLedger
      ? new OrderBudgetCoordinator(ctx.storage, {
        orderLedger: this.ledger,
        budgetLedger: this.budgetLedger
      })
      : null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST") return reply({ error: "Not found" }, 404);

    if (url.pathname === "/reconcile") {
      const length = request.headers.get("Content-Length");
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > 1024)) {
        return reply({ error: "Reconciliation request is too large" }, 413);
      }
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return reply({ error: "JSON content type required" }, 415);
      }
      try {
        const { text: raw, byteLength: actualLength } = await readBoundedRequestText(request, 1024);
        if (length !== null && Number(length) !== actualLength) {
          return reply({ error: "Content-Length does not match request body" }, 400);
        }
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "expectedVersion,orderId" ||
            typeof body.orderId !== "string" || !Number.isSafeInteger(body.expectedVersion) ||
            body.expectedVersion < 1) {
          return reply({ error: "Invalid reconciliation payload" }, 400);
        }
        const result = await this.ledger.reconcile(body.orderId, body.expectedVersion);
        if (!result.ok) {
          const status = result.rateLimited ? 429 : result.conflict ? 409 :
            result.reason === "Server-side signature reconciler is not configured" ? 503 : 400;
          return reply(result, status);
        }
        return reply({ ok: true, reconciliation: result });
      } catch (error) {
        if (error?.code === "BODY_TOO_LARGE") {
          return reply({ error: "Reconciliation request is too large" }, 413);
        }
        return reply({ error: "Reconciliation failed closed" }, 503);
      }
    }

    if (url.pathname === "/wallet-ownership-issue" || url.pathname === "/wallet-ownership-verify" ||
        url.pathname === "/wallet-ownership-status") {
      if (!this.walletOwnershipLedger) {
        return reply({ error: "Wallet ownership challenge integrity or domain is not configured" }, 503);
      }
      const maxBytes = url.pathname === "/wallet-ownership-verify" ? 4096 : 256;
      const length = request.headers.get("Content-Length");
      if (length !== null && (!/^[0-9]+$/.test(length) || Number(length) > maxBytes)) {
        return reply({ error: "Wallet ownership request is too large or malformed" }, 413);
      }
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return reply({ error: "JSON content type required" }, 415);
      }
      try {
        const { text: raw, byteLength } = await readBoundedRequestText(request, maxBytes);
        if (length !== null && Number(length) !== byteLength) {
          return reply({ error: "Content-Length does not match request body" }, 400);
        }
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return reply({ error: "Invalid wallet ownership request" }, 400);
        }
        let result;
        if (url.pathname === "/wallet-ownership-issue") {
          if (Object.keys(body).sort().join(",") !== "owner,sessionBinding" || typeof body.owner !== "string" || typeof body.sessionBinding !== "string") {
            return reply({ error: "Only the public wallet address is accepted" }, 400);
          }
          result = await this.walletOwnershipLedger.issue(body.owner, body.sessionBinding);
        } else if (url.pathname === "/wallet-ownership-verify") {
          if (Object.keys(body).sort().join(",") !== "challengeId,message,owner,sessionBinding,signature" ||
              typeof body.owner !== "string" || typeof body.sessionBinding !== "string" || typeof body.challengeId !== "string" ||
              typeof body.message !== "string" || body.message.length > 2048 ||
              typeof body.signature !== "string" || body.signature.length > 88) {
            return reply({ error: "Invalid wallet ownership proof fields" }, 400);
          }
          result = await this.walletOwnershipLedger.verifyAndConsume(body);
        } else {
          if (Object.keys(body).sort().join(",") !== "owner,sessionBinding" || typeof body.owner !== "string" || typeof body.sessionBinding !== "string") {
            return reply({ error: "Only the public wallet address is accepted" }, 400);
          }
          result = await this.walletOwnershipLedger.getVerifiedWallet(body.owner, body.sessionBinding);
        }
        if (!result.ok) return reply(result, 400);
        return reply(result);
      } catch (error) {
        if (error?.code === "BODY_TOO_LARGE") {
          return reply({ error: "Wallet ownership request is too large" }, 413);
        }
        return reply({ error: "Wallet ownership challenge failed closed" }, 503);
      }
    }

    if (url.pathname === "/reserve-coordinated-order") {
      if (!this.orderBudgetCoordinator || !this.budgetPolicy) {
        return reply({ error: "Atomic order/budget policy is not fully configured" }, 503);
      }
      const length = request.headers.get("Content-Length");
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > 8192)) {
        return reply({ error: "Coordinated reservation request is too large or malformed" }, 413);
      }
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return reply({ error: "JSON content type required" }, 415);
      }
      try {
        const { text: raw, byteLength } = await readBoundedRequestText(request, 8192);
        if (length !== null && Number(length) !== byteLength) {
          return reply({ error: "Content-Length does not match request body" }, 400);
        }
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "budget,record" ||
            !body.budget || typeof body.budget !== "object" || Array.isArray(body.budget) ||
            Object.keys(body.budget).sort().join(",") !== "amountLamports,feeLamports,owner,reservationId,sessionBinding" ||
            !body.record || typeof body.record !== "object" || Array.isArray(body.record)) {
          return reply({ error: "Invalid coordinated reservation payload" }, 400);
        }
        const record = body.record;
        const binding = record.settlementBinding;
        const policy = this.budgetPolicy;
        const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
        if (!validateOrderRecord(record).ok || record.status !== "created" ||
            typeof record.evidenceDigest !== "string" || !/^[a-f0-9]{64}$/.test(record.evidenceDigest) ||
            !Number.isSafeInteger(record.evidenceExpiresAt) || record.evidenceExpiresAt <= Date.now() ||
            !binding || binding.inputMint !== WRAPPED_SOL_MINT ||
            typeof binding.inputAmountAtomic !== "string" ||
            typeof binding.maxFeeLamports !== "string" ||
            binding.maxFeeLamports !== policy.maxFeeLamports ||
            body.budget.reservationId !== record.orderId ||
            body.budget.owner !== binding.owner ||
            body.budget.amountLamports !== binding.inputAmountAtomic ||
            body.budget.feeLamports !== binding.maxFeeLamports ||
            typeof body.budget.sessionBinding !== "string" ||
            !/^[a-f0-9]{64}$/.test(body.budget.sessionBinding) ||
            typeof body.requestHash !== "string" ||
            !/^[a-f0-9]{64}$/.test(body.requestHash)) {
          return reply({ error: "Order evidence, wrapped-SOL denomination, wallet binding, or fee policy is invalid" }, 400);
        }
        // The Durable Object derives the idempotency fingerprint from the
        // complete validated order and wallet/session-bound budget payload.
        // Never trust a caller-supplied hash that may omit settlement fields.
        const requestHash = await coordinatedRequestHash(record, body.budget);
        const result = await this.orderBudgetCoordinator.reserveOrder({
          record,
          requestHash,
          budget: {
            reservationId: body.budget.reservationId,
            amountLamports: body.budget.amountLamports,
            feeLamports: body.budget.feeLamports,
            maxOrderLamports: policy.maxOrderLamports,
            maxDailyLamports: policy.maxDailyLamports,
            maxOpenPositions: policy.maxOpenPositions,
            owner: body.budget.owner,
            sessionBinding: body.budget.sessionBinding
          }
        });
        if (!result.ok) return reply(result, result.conflict ? 409 : 400);
        return reply({ ok: true, reservation: result, execution: "not-authorized" });
      } catch (error) {
        if (error?.code === "BODY_TOO_LARGE") return reply({ error: "Coordinated reservation request is too large" }, 413);
        return reply({ error: "Atomic order/budget reservation failed closed" }, 503);
      }
    }

    if (url.pathname === "/reserve-budget" || url.pathname === "/release-budget") {
      if (!this.budgetLedger) return reply({ error: "Budget ledger integrity is not configured" }, 503);
      const maxBytes = 1024;
      const length = request.headers.get("Content-Length");
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
        return reply({ error: "Budget request is too large or malformed" }, 413);
      }
      if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return reply({ error: "JSON content type required" }, 415);
      }
      try {
        const { text: raw, byteLength } = await readBoundedRequestText(request, maxBytes);
        if (length !== null && Number(length) !== byteLength) {
          return reply({ error: "Content-Length does not match request body" }, 400);
        }
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return reply({ error: "Invalid budget request" }, 400);
        }
        let result;
        if (url.pathname === "/reserve-budget") {
          if (Object.keys(body).sort().join(",") !== "amountLamports,feeLamports,owner,reservationId,sessionBinding" ||
              typeof body.owner !== "string" || typeof body.sessionBinding !== "string") {
            return reply({ error: "Invalid wallet-bound budget reservation fields" }, 400);
          }
          const policy = this.budgetPolicy;
          if (!policy) return reply({ error: "Server-side budget policy is not fully configured" }, 503);
          if (BigInt(body.feeLamports) > BigInt(policy.maxFeeLamports)) {
            return reply({ error: "Budget fee exceeds the server-side fee ceiling" }, 400);
          }
          result = await this.budgetLedger.reserve({
            reservationId: body.reservationId,
            amountLamports: body.amountLamports,
            feeLamports: body.feeLamports,
            maxOrderLamports: policy.maxOrderLamports,
            maxDailyLamports: policy.maxDailyLamports,
            maxOpenPositions: policy.maxOpenPositions,
            owner: body.owner,
            sessionBinding: body.sessionBinding
          });
        } else {
          if (Object.keys(body).sort().join(",") !== "owner,reservationId,sessionBinding" ||
              typeof body.reservationId !== "string" || typeof body.owner !== "string" ||
              typeof body.sessionBinding !== "string") {
            return reply({ error: "Invalid wallet-bound budget release fields" }, 400);
          }
          result = await this.budgetLedger.releaseForWallet(
            body.reservationId, body.owner, body.sessionBinding
          );
        }
        if (!result.ok) return reply(result, result.conflict ? 409 : 400);
        return reply({ ok: true, budget: result });
      } catch (error) {
        if (error?.code === "BODY_TOO_LARGE") return reply({ error: "Budget request is too large" }, 413);
        return reply({ error: "Budget ledger request failed closed" }, 503);
      }
    }

    if (url.pathname !== "/reserve-evidence") return reply({ error: "Not found" }, 404);
    const secret = this.env.LIVE_ORDER_EVIDENCE_HMAC_SECRET;
    if (typeof secret !== "string" || secret.length < 32) {
      return reply({ error: "Ledger evidence verification is not configured" }, 503);
    }
    const length = request.headers.get("Content-Length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 8192)) {
      return reply({ error: "Reservation request is too large or malformed" }, 413);
    }
    if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return reply({ error: "JSON content type required" }, 415);
    }
    try {
      const { text: raw, byteLength: actualLength } = await readBoundedRequestText(request, 8192);
      if (length !== null && Number(length) !== actualLength) {
        return reply({ error: "Content-Length does not match request body" }, 400);
      }
      const body = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).sort().join(",") !== "attestation,binding") {
        return reply({ error: "Invalid reservation payload" }, 400);
      }
      const result = await reservePreparedEvidence({
        binding: body.binding,
        attestation: body.attestation,
        ledger: this.ledger,
        secret
      });
      if (!result.ok) return reply(result, result.conflict ? 409 : 400);
      return reply({ ok: true, reservation: result });
    } catch (error) {
      if (error?.code === "BODY_TOO_LARGE") {
        return reply({ error: "Reservation request is too large" }, 413);
      }
      return reply({ error: "Reservation failed closed" }, 400);
    }
  }
}
