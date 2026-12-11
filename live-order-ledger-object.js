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
          const maxOpenPositions = Number(this.env.LIVE_ORDER_MAX_OPEN_POSITIONS);
          result = await this.budgetLedger.reserve({
            reservationId: body.reservationId,
            amountLamports: body.amountLamports,
            feeLamports: body.feeLamports,
            maxOrderLamports: this.env.LIVE_ORDER_MAX_ORDER_LAMPORTS,
            maxDailyLamports: this.env.LIVE_ORDER_MAX_DAILY_LAMPORTS,
            maxOpenPositions,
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
