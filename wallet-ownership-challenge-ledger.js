import { sealLedgerEntry, verifyLedgerEntry } from "./live-order-ledger-integrity.js";
import { buildWalletOwnershipMessage, verifyWalletOwnershipProof } from "./solana-wallet-ownership-proof.js";

const PREFIX = "wallet-ownership-challenge:v1:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TTL_MS = 5 * 60 * 1000;

function encodeNonce(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Durable, HMAC-authenticated, single-use wallet ownership challenges. */
export class WalletOwnershipChallengeLedger {
  constructor(storage, {
    integritySecret, domain, now = () => Date.now(), cryptoImpl = globalThis.crypto
  } = {}) {
    if (!storage || typeof storage.transaction !== "function") {
      throw new TypeError("Wallet ownership challenge storage is unavailable");
    }
    if (typeof integritySecret !== "string" || new TextEncoder().encode(integritySecret).byteLength < 32) {
      throw new TypeError("Wallet ownership challenge integrity is not configured");
    }
    if (!cryptoImpl?.subtle || typeof cryptoImpl.randomUUID !== "function" ||
        typeof cryptoImpl.getRandomValues !== "function") {
      throw new TypeError("Wallet ownership cryptography is unavailable");
    }
    this.storage = storage;
    this.integritySecret = integritySecret;
    this.domain = domain;
    this.now = now;
    this.crypto = cryptoImpl;
  }

  async issue(owner, sessionBinding) {
    if (typeof sessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(sessionBinding)) {
      return { ok: false, reason: "Authenticated wallet ownership session binding is invalid" };
    }
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < 0) return { ok: false, reason: "Challenge clock is invalid" };
    const challenge = {
      challengeId: this.crypto.randomUUID(),
      owner,
      sessionBinding,
      nonce: encodeNonce(this.crypto.getRandomValues(new Uint8Array(32))),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TTL_MS).toISOString(),
      status: "pending"
    };
    let message;
    try {
      message = buildWalletOwnershipMessage({ domain: this.domain, challenge });
    } catch {
      return { ok: false, reason: "Wallet address or verification domain is invalid" };
    }
    try {
      const sealed = await sealLedgerEntry(challenge, this.integritySecret);
      await this.storage.transaction(async txn => {
        const key = PREFIX + challenge.challengeId;
        if (await txn.get(key)) throw new Error("Challenge identifier collision");
        await txn.put(key, sealed);
      });
      return Object.freeze({ ok: true, challenge, message, transactionAuthorization: false });
    } catch {
      return { ok: false, reason: "Wallet ownership challenge storage failed closed" };
    }
  }

  async verifyAndConsume({ owner, challengeId, message, signature, sessionBinding } = {}) {
    if (typeof challengeId !== "string" || !UUID_PATTERN.test(challengeId)) {
      return { ok: false, reason: "Wallet ownership challenge identifier is invalid" };
    }
    if (typeof sessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(sessionBinding)) {
      return { ok: false, reason: "Authenticated wallet ownership session binding is invalid" };
    }
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < 0) {
      return { ok: false, reason: "Challenge verification clock is invalid" };
    }
    try {
      return await this.storage.transaction(async txn => {
        const key = PREFIX + challengeId;
        const stored = await txn.get(key);
        if (!stored || !(await verifyLedgerEntry(stored, this.integritySecret))) {
          return { ok: false, reason: "Wallet ownership challenge is missing or failed integrity verification" };
        }
        const { integrity: _integrity, ...challenge } = stored;
        if (challenge.challengeId !== challengeId || challenge.owner !== owner ||
            challenge.sessionBinding !== sessionBinding || challenge.status !== "pending") {
          return { ok: false, reason: "Wallet ownership challenge is not pending for this wallet" };
        }
        const proof = await verifyWalletOwnershipProof({
          domain: this.domain, owner, message, signature, challenge, now,
          subtle: this.crypto.subtle
        });
        if (!proof.ok) return proof;
        const consumed = await sealLedgerEntry({
          ...challenge, status: "consumed"
        }, this.integritySecret);
        const ownership = {
          owner: proof.owner,
          sessionBinding,
          challengeId: proof.challengeId,
          verifiedAt: proof.verifiedAt,
          expiresAt: new Date(now + 10 * 60 * 1000).toISOString(),
          evidenceClass: proof.evidenceClass,
          transactionAuthorization: false
        };
        const sealedOwnership = await sealLedgerEntry(ownership, this.integritySecret);
        await txn.put(key, consumed);
        await txn.put("wallet-ownership-proof:v1:" + proof.owner, sealedOwnership);
        return Object.freeze({ ok: true, proof, ownership, consumed: true });
      });
    } catch {
      return { ok: false, reason: "Wallet ownership verification storage failed closed" };
    }
  }

  async getVerifiedWallet(owner, sessionBinding) {
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < 0 || typeof owner !== "string" ||
        typeof sessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(sessionBinding)) {
      return { ok: false, reason: "Wallet ownership status request is invalid" };
    }
    try {
      return await this.storage.transaction(async txn => {
        const stored = await txn.get("wallet-ownership-proof:v1:" + owner);
        if (!stored || !(await verifyLedgerEntry(stored, this.integritySecret))) {
          return { ok: true, verified: false };
        }
        const { integrity: _integrity, ...ownership } = stored;
        const expiresAt = Date.parse(ownership.expiresAt);
        if (ownership.owner !== owner || ownership.sessionBinding !== sessionBinding ||
            ownership.transactionAuthorization !== false ||
            ownership.evidenceClass !== "ed25519-wallet-ownership-challenge" ||
            !Number.isFinite(expiresAt) || expiresAt <= now) {
          return { ok: true, verified: false };
        }
        return Object.freeze({ ok: true, verified: true, ownership });
      });
    } catch {
      return { ok: false, reason: "Wallet ownership status storage failed closed" };
    }
  }
}
