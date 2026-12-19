const TRUSTED_TIME_V2_DOMAIN = "solana-smart-bot-trusted-time-v2";
const TRUSTED_TIME_V2_KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const TRUSTED_TIME_V2_NONCE_RE = /^[a-f0-9]{64}$/;
const TRUSTED_TIME_V2_OPERATOR_RE = /^[a-z0-9][a-z0-9.-]{2,127}$/;

const TRUSTED_TIME_DOMAIN = "solana-smart-bot-trusted-time-v1";

function decodeTrustedTimeBase64(value, expectedLength) {
  if (typeof value !== "string" || value.length > 256) return null;
  try {
    const binary = atob(value);
    if (btoa(binary) !== value) return null;
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return bytes.length === expectedLength ? bytes : null;
  } catch {
    return null;
  }
}

async function verifyTrustedTimeV2AttestationProof({
  keyId, expectedKeyId, nonce, timestampMs, uncertaintyMs, sourceOperatorIds,
  signature, pinnedPublicKeyBase64
} = {}) {
  if (typeof expectedKeyId !== "string" || !TRUSTED_TIME_V2_KEY_ID_RE.test(expectedKeyId) ||
      typeof keyId !== "string" || !TRUSTED_TIME_V2_KEY_ID_RE.test(keyId) ||
      keyId !== expectedKeyId) {
    return { ok: false, reason: "Trusted time V2 key ID is not pinned or does not match" };
  }
  if (typeof nonce !== "string" || !TRUSTED_TIME_V2_NONCE_RE.test(nonce) ||
      !Number.isSafeInteger(timestampMs) || timestampMs <= 0 ||
      !Number.isSafeInteger(uncertaintyMs) || uncertaintyMs < 0 || uncertaintyMs > 10_000 ||
      !Array.isArray(sourceOperatorIds) || sourceOperatorIds.length !== 3 ||
      !sourceOperatorIds.every(id => typeof id === "string" && TRUSTED_TIME_V2_OPERATOR_RE.test(id)) ||
      sourceOperatorIds[0] >= sourceOperatorIds[1] ||
      sourceOperatorIds[1] >= sourceOperatorIds[2]) {
    return { ok: false, reason: "Trusted time V2 proof fields are invalid" };
  }
  const publicKey = decodeTrustedTimeBase64(pinnedPublicKeyBase64, 32);
  const signatureBytes = decodeTrustedTimeBase64(signature, 64);
  if (!publicKey || !signatureBytes) {
    return { ok: false, reason: "Trusted time V2 pinned key or signature encoding is invalid" };
  }
  const payload = [
    TRUSTED_TIME_V2_DOMAIN, keyId, nonce, String(timestampMs), String(uncertaintyMs),
    sourceOperatorIds[0], sourceOperatorIds[1], sourceOperatorIds[2]
  ].join("\n");
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    const verified = await crypto.subtle.verify(
      { name: "Ed25519" }, key, signatureBytes, new TextEncoder().encode(payload)
    );
    return verified
      ? { ok: true, keyId, nonce, timestampMs, uncertaintyMs, sourceOperatorIds: [...sourceOperatorIds] }
      : { ok: false, reason: "Trusted time V2 signature verification failed" };
  } catch {
    return { ok: false, reason: "Trusted time V2 signature verification failed" };
  }
}


async function verifyTrustedTimeAttestationProof({ nonce, timestampMs, signature, publicKeyBase64 } = {}) {
  if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce) ||
      !Number.isSafeInteger(timestampMs) || timestampMs <= 0) {
    return { ok: false, reason: "Trusted time proof fields are invalid" };
  }
  const publicKey = decodeTrustedTimeBase64(publicKeyBase64, 32);
  const signatureBytes = decodeTrustedTimeBase64(signature, 64);
  if (!publicKey || !signatureBytes) {
    return { ok: false, reason: "Trusted time proof key or signature encoding is invalid" };
  }
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    const verified = await crypto.subtle.verify(
      { name: "Ed25519" }, key, signatureBytes,
      new TextEncoder().encode(TRUSTED_TIME_DOMAIN + "\n" + nonce + "\n" + String(timestampMs))
    );
    return verified
      ? { ok: true, nonce, timestampMs }
      : { ok: false, reason: "Trusted time attestation signature verification failed" };
  } catch {
    return { ok: false, reason: "Trusted time attestation signature verification failed" };
  }
}

const STATE_KEY = "paper-state";
const VERSION_KEY = "paper-state-version";
const IMPORT_KEY = "paper-state-imported";
const TRUSTED_TIME_WATERMARK_KEY = "trusted-time-watermark";
const TRUSTED_TIME_V2_WATERMARK_KEY = "trusted-time-v2-interval-watermark";
const DEFAULT_STATE = {
  balance: 100,
  trades: [],
  autoEnabled: false,
  paused: false,
  scannedMints: [],
  deferredMints: [],
  lastRunAt: null,
  lastMessage: "بۆتی سێرڤەر ئامادەیە؛ کڕینی خۆکار ناچالاکە.",
  lastScanReport: [],
  updatedAt: null
};
const MAX_STATE_BYTES = 1_000_000;
const LIMITS = {
  trades: 500,
  scannedMints: 1000,
  deferredMints: 1000,
  lastScanReport: 20
};
const ALLOWED_PATCH_KEYS = new Set([
  "autoEnabled", "paused", "scannedMints", "deferredMints", "lastRunAt", "lastMessage", "lastScanReport"
]);
const ALLOWED_STATE_KEYS = new Set([
  "balance", "trades", "autoEnabled", "paused", "scannedMints",
  "deferredMints", "lastRunAt", "lastMessage", "lastScanReport", "updatedAt"
]);

const OPERATION_PREFIX = "paper-state-operation:";
const IDEM_RE = /^[A-Za-z0-9:_-]{16,160}$/;
const MAX_OPERATION_BYTES = 64 * 1024;
const FORBIDDEN_KEYS = new Set([
  "privatekey", "secretkey", "seedphrase", "mnemonic", "signedtransaction",
  "signature", "walletsecret", "walletprivatekey", "walletaddress", "signer",
  "transaction", "rawtransaction", "transactionbytes", "rpcurl"
]);
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function hasForbiddenMaterial(value, depth = 0) {
  if (depth > 12) return true;
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(item => hasForbiddenMaterial(item, depth + 1));
  return Object.entries(value).some(([key, child]) =>
    FORBIDDEN_KEYS.has(key.replace(/[^a-z]/gi, "").toLowerCase()) || hasForbiddenMaterial(child, depth + 1));
}
function validateOperationState(input) {
  const state = validateState(input);
  if (state.trades.some(trade => trade.mode !== "paper")) throw new TypeError("Paper operation state contains a non-paper trade");
  if (hasForbiddenMaterial(state)) throw new TypeError("Paper operation state contains forbidden material");
  return state;
}


function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

async function readBoundedJsonRequest(request, maxBytes) {
  const contentType = String(request.headers.get("content-type") || "")
    .split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new TypeError("Trusted-time proof content type must be application/json");
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null &&
      (!/^[0-9]+$/.test(declaredLength) || !Number.isSafeInteger(Number(declaredLength)) ||
       Number(declaredLength) > maxBytes)) {
    throw new TypeError("Trusted-time proof body is oversized or has an invalid content length");
  }
  if (!request.body || typeof request.body.getReader !== "function") {
    throw new TypeError("Trusted-time proof body is missing");
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        await reader.cancel();
        throw new TypeError("Trusted-time proof body is invalid");
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new TypeError("Trusted-time proof body exceeds the size limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    if (error instanceof TypeError) throw error;
    throw new TypeError("Trusted-time proof body could not be read");
  }

  if (declaredLength !== null && Number(declaredLength) !== total) {
    throw new TypeError("Trusted-time proof body length does not match content-length");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TypeError("Trusted-time proof body is not valid UTF-8");
  }
  return JSON.parse(raw);
}

function validateState(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("State must be an object");
  }
  const unknownKeys = Object.keys(input).filter(key => !ALLOWED_STATE_KEYS.has(key));
  if (unknownKeys.length) {
    throw new TypeError("State contains unsupported fields");
  }
  if (typeof input.balance !== "number" || !Number.isFinite(input.balance) || input.balance < 0) {
    throw new TypeError("Invalid balance");
  }
  if (typeof input.autoEnabled !== "boolean" || typeof input.paused !== "boolean") {
    throw new TypeError("Invalid automation flags");
  }
  if (input.lastRunAt !== null && (typeof input.lastRunAt !== "string" || input.lastRunAt.length > 64)) {
    throw new TypeError("Invalid lastRunAt");
  }
  if (input.lastMessage !== undefined && (typeof input.lastMessage !== "string" || input.lastMessage.length > 2000)) {
    throw new TypeError("Invalid lastMessage");
  }
  if (input.updatedAt !== undefined && input.updatedAt !== null &&
      (typeof input.updatedAt !== "string" || input.updatedAt.length > 64)) {
    throw new TypeError("Invalid updatedAt");
  }
  for (const key of Object.keys(LIMITS)) {
    if (!Array.isArray(input[key]) || input[key].length > LIMITS[key]) {
      throw new TypeError("Invalid or oversized " + key);
    }
  }
  // Validate collection entry shapes before they reach Cron/UI consumers.
  // Keep historical trade fields extensible; require only the stable identity
  // and numeric fields the paper-trading engine reads.
  if (input.trades.some(trade =>
    !trade || typeof trade !== "object" || Array.isArray(trade) ||
    typeof trade.mint !== "string" || !trade.mint || trade.mint.length > 64 ||
    (trade.buyPrice !== undefined &&
      (typeof trade.buyPrice !== "number" || !Number.isFinite(trade.buyPrice) || trade.buyPrice <= 0)) ||
    (trade.tokens !== undefined &&
      (typeof trade.tokens !== "number" || !Number.isFinite(trade.tokens) || trade.tokens < 0)) ||
    (trade.sold !== undefined && typeof trade.sold !== "boolean")
  )) {
    throw new TypeError("Invalid trade entry");
  }
  if (input.scannedMints.some(mint => typeof mint !== "string" || !mint || mint.length > 64)) {
    throw new TypeError("Invalid scanned mint entry");
  }
  if (input.deferredMints.some(item =>
    !item || typeof item !== "object" || Array.isArray(item) ||
    typeof item.mint !== "string" || !item.mint || item.mint.length > 64 ||
    !Number.isFinite(item.retryAt) || item.retryAt < 0
  )) {
    throw new TypeError("Invalid deferred mint entry");
  }
  if (input.lastScanReport.some(item =>
    !item || typeof item !== "object" || Array.isArray(item) ||
    typeof item.mint !== "string" || !item.mint ||
    typeof item.status !== "string" || !item.status || item.status.length > 64 ||
    !Array.isArray(item.reasons) || item.reasons.length > 12 ||
    item.reasons.some(reason => typeof reason !== "string" || reason.length > 500)
  )) {
    throw new TypeError("Invalid scan report entry");
  }
  const state = { ...DEFAULT_STATE, ...input };
  if (new TextEncoder().encode(JSON.stringify(state)).byteLength > MAX_STATE_BYTES) {
    throw new TypeError("Paper state exceeds the 1 MB storage limit");
  }
  // Never silently truncate data at the coordination boundary.
  for (const [key, limit] of Object.entries(LIMITS)) {
    if (state[key].length > limit) throw new TypeError("Oversized " + key);
  }
  return state;
}

export class PaperStateCoordinator {
  constructor(stateful, env = {}) {
    this.stateful = stateful;
    this.storage = stateful.storage;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/trusted-time/v2/advance" && request.method === "POST") {
        const body = await readBoundedJsonRequest(request, 2048);
        const expectedKeys = "keyId,nonce,signature,sourceOperatorIds,timestampMs,uncertaintyMs";
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== expectedKeys) {
          throw new TypeError("Invalid trusted-time V2 proof payload");
        }
        return response(await this.advanceTrustedTimeV2(body));
      }
      if (url.pathname === "/trusted-time/advance" && request.method === "POST") {
        const body = await readBoundedJsonRequest(request, 1024);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "nonce,signature,timestampMs") {
          throw new TypeError("Invalid trusted-time proof payload");
        }
        return response(await this.advanceTrustedTime(body));
      }
      if (url.pathname === "/snapshot" && request.method === "GET") {
        return response(await this.snapshot());
      }
      if (url.pathname === "/status" && request.method === "GET") {
        return response(await this.status());
      }
      if (url.pathname === "/patch" && request.method === "POST") {
        return response(await this.patch(await request.json()));
      }
      if (url.pathname === "/commit" && request.method === "POST") {
        const body = await request.json();
        return response(await this.commit(body.expectedVersion, body.state));
      }
      if (url.pathname === "/import" && request.method === "POST") {
        return response(await this.importOnce(await request.json()));
      }
      if (url.pathname === "/import-once" && request.method === "POST") {
        return response(await this.importOnceWithIdentity(await request.json()));
      }
      if (url.pathname === "/operation/read" && request.method === "POST") {
        return response(await this.readOperation(await request.json()));
      }
      if (url.pathname === "/operation/commit" && request.method === "POST") {
        return response(await this.commitOperation(await request.json()));
      }
      return response({ error: "Not found" }, 404);
    } catch (error) {
      const message = String(error?.message || error);
      const status = message === "Version conflict" || message === "Already initialized" ||
        message === "Operation conflict" || message === "Trusted time rollback or replay detected"
        ? 409
        : error instanceof TypeError || error instanceof SyntaxError
          ? 400
          : 503;
      return response({ error: message }, status);
    }
  }

  async advanceTrustedTime(proof) {
    const verified = await verifyTrustedTimeAttestationProof({
      ...proof,
      publicKeyBase64: this.env.TRUSTED_TIME_PUBLIC_KEY
    });
    if (!verified.ok) throw new TypeError(verified.reason);
    return this.storage.transaction(async txn => {
      const previous = await txn.get(TRUSTED_TIME_WATERMARK_KEY);
      if (previous !== undefined &&
          (!Number.isSafeInteger(previous) || verified.timestampMs <= previous)) {
        throw new Error("Trusted time rollback or replay detected");
      }
      await txn.put(TRUSTED_TIME_WATERMARK_KEY, verified.timestampMs);
      return {
        ok: true,
        timestampMs: verified.timestampMs,
        previousTimestampMs: previous ?? null
      };
    });
  }

  async advanceTrustedTimeV2(proof) {
    const verified = await verifyTrustedTimeV2AttestationProof({
      ...proof,
      expectedKeyId: this.env.TRUSTED_TIME_V2_KEY_ID,
      pinnedPublicKeyBase64: this.env.TRUSTED_TIME_V2_PUBLIC_KEY
    });
    if (!verified.ok) throw new TypeError(verified.reason);
    const lowerBoundMs = verified.timestampMs - verified.uncertaintyMs;
    const upperBoundMs = verified.timestampMs + verified.uncertaintyMs;
    if (!Number.isSafeInteger(lowerBoundMs) || !Number.isSafeInteger(upperBoundMs)) {
      throw new TypeError("Trusted time V2 interval is outside the safe integer range");
    }
    return this.storage.transaction(async txn => {
      const previous = await txn.get(TRUSTED_TIME_V2_WATERMARK_KEY);
      if (previous !== undefined &&
          (!previous || !Number.isSafeInteger(previous.lowerBoundMs) ||
           !Number.isSafeInteger(previous.upperBoundMs) ||
           lowerBoundMs <= previous.lowerBoundMs ||
           upperBoundMs <= previous.upperBoundMs)) {
        throw new Error("Trusted time V2 interval rollback or replay detected");
      }
      const watermark = { lowerBoundMs, upperBoundMs, keyId: verified.keyId };
      await txn.put(TRUSTED_TIME_V2_WATERMARK_KEY, watermark);
      return {
        ok: true,
        version: 2,
        timestampMs: verified.timestampMs,
        uncertaintyMs: verified.uncertaintyMs,
        lowerBoundMs,
        upperBoundMs,
        keyId: verified.keyId,
        sourceOperatorIds: verified.sourceOperatorIds,
        previousInterval: previous ?? null
      };
    });
  }

  async snapshot() {
    return this.storage.transaction(async txn => {
      const state = await txn.get(STATE_KEY);
      const version = Number(await txn.get(VERSION_KEY) || 0);
      return { initialized: state !== undefined, state: state ?? null, version };
    });
  }

  async status() {
    return this.storage.transaction(async txn => ({
      initialized: (await txn.get(STATE_KEY)) !== undefined,
      version: Number(await txn.get(VERSION_KEY) || 0),
      imported: !!(await txn.get(IMPORT_KEY))
    }));
  }

  async patch(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new TypeError("Patch must be an object");
    }
    const keys = Object.keys(patch);
    if (!keys.length || keys.some(key => !ALLOWED_PATCH_KEYS.has(key))) {
      throw new TypeError("Patch contains unsupported fields");
    }
    return this.storage.transaction(async txn => {
      const current = await txn.get(STATE_KEY);
      if (current === undefined) throw new Error("State is not initialized");
      const next = validateState({ ...current, ...patch, updatedAt: new Date().toISOString() });
      const version = Number(await txn.get(VERSION_KEY) || 0) + 1;
      await txn.put(STATE_KEY, next);
      await txn.put(VERSION_KEY, version);
      return { ok: true, state: next, version };
    });
  }

  async commit(expectedVersion, candidate) {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      throw new TypeError("Invalid expected version");
    }
    const next = validateState(candidate);
    return this.storage.transaction(async txn => {
      const current = await txn.get(STATE_KEY);
      if (current === undefined) throw new Error("State is not initialized");
      const version = Number(await txn.get(VERSION_KEY) || 0);
      if (version !== expectedVersion) throw new Error("Version conflict");
      next.updatedAt = new Date().toISOString();
      const nextVersion = version + 1;
      await txn.put(STATE_KEY, next);
      await txn.put(VERSION_KEY, nextVersion);
      return { ok: true, state: next, version: nextVersion };
    });
  }

  async importOnce(source) {
    const next = validateState(source);
    return this.storage.transaction(async txn => {
      const current = await txn.get(STATE_KEY);
      const imported = await txn.get(IMPORT_KEY);
      if (current !== undefined || imported === true) throw new Error("Already initialized");
      await txn.put(STATE_KEY, next);
      await txn.put(VERSION_KEY, 1);
      await txn.put(IMPORT_KEY, true);
      return { ok: true, version: 1, imported: true };
    });
  }


  async importOnceWithIdentity(input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        typeof input.idempotencyKey !== "string" || !IDEM_RE.test(input.idempotencyKey) ||
        typeof input.requestHash !== "string" || !/^[a-f0-9]{64}$/i.test(input.requestHash)) {
      throw new TypeError("Invalid one-time Paper migration identity");
    }
    const next = validateState(input.state);
    if (next.trades.some(trade => trade.mode !== "paper") || hasForbiddenMaterial(next)) {
      throw new TypeError("Legacy migration must contain Paper-only data");
    }
    return this.storage.transaction(async txn => {
      const current = await txn.get(STATE_KEY);
      const prior = await txn.get(IMPORT_KEY);
      if (prior && typeof prior === "object" &&
          prior.idempotencyKey === input.idempotencyKey && prior.requestHash === input.requestHash) {
        return { ok: true, imported: true, replay: true, version: Number(await txn.get(VERSION_KEY) || 1), state: current };
      }
      if (current !== undefined || prior) throw new Error("Already initialized");
      next.updatedAt = new Date().toISOString();
      await txn.put(STATE_KEY, next);
      await txn.put(VERSION_KEY, 1);
      await txn.put(IMPORT_KEY, { idempotencyKey: input.idempotencyKey, requestHash: input.requestHash });
      return { ok: true, imported: true, replay: false, version: 1, state: next };
    });
  }

  async readOperation(input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        typeof input.idempotencyKey !== "string" || !IDEM_RE.test(input.idempotencyKey) ||
        typeof input.requestHash !== "string" || !/^[a-f0-9]{64}$/i.test(input.requestHash) ||
        !["buy", "sell"].includes(input.action)) throw new TypeError("Invalid Paper operation lookup");
    return this.storage.transaction(async txn => {
      const prior = await txn.get(OPERATION_PREFIX + input.idempotencyKey);
      if (!prior) return { found: false };
      if (prior.requestHash !== input.requestHash || prior.action !== input.action) throw new Error("Operation conflict");
      return { found: true, replay: true, result: prior.result, state: prior.state, version: prior.version };
    });
  }

  async commitOperation(input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        typeof input.idempotencyKey !== "string" || !IDEM_RE.test(input.idempotencyKey) ||
        typeof input.requestHash !== "string" || !/^[a-f0-9]{64}$/i.test(input.requestHash) ||
        !["buy", "sell"].includes(input.action) ||
        !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 ||
        !input.result || typeof input.result !== "object" || Array.isArray(input.result) ||
        hasForbiddenMaterial(input.result)) throw new TypeError("Invalid Paper operation commit");
    const next = validateOperationState(input.state);
    const stateBytes = new TextEncoder().encode(stableJson(next)).byteLength;
    const resultBytes = new TextEncoder().encode(stableJson(input.result)).byteLength;
    if (stateBytes > MAX_STATE_BYTES || resultBytes > MAX_OPERATION_BYTES) throw new TypeError("Paper operation payload exceeds limit");
    return this.storage.transaction(async txn => {
      const operationKey = OPERATION_PREFIX + input.idempotencyKey;
      const prior = await txn.get(operationKey);
      if (prior) {
        if (prior.requestHash !== input.requestHash || prior.action !== input.action) throw new Error("Operation conflict");
        return { ok: true, replay: true, result: prior.result, state: prior.state, version: prior.version };
      }
      const current = await txn.get(STATE_KEY);
      if (current === undefined) throw new Error("State is not initialized");
      const version = Number(await txn.get(VERSION_KEY) || 0);
      if (version !== input.expectedVersion) throw new Error("Version conflict");
      next.updatedAt = new Date().toISOString();
      const nextVersion = version + 1;
      const storedResult = { ...input.result, state: next };
      await txn.put(STATE_KEY, next);
      await txn.put(VERSION_KEY, nextVersion);
      await txn.put(operationKey, {
        requestHash: input.requestHash, action: input.action,
        result: storedResult, state: next, version: nextVersion
      });
      return { ok: true, replay: false, result: storedResult, state: next, version: nextVersion };
    });
  }

}
