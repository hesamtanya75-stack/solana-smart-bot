const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const NONCE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 30 * 1000;

function decodeBase58(value, expectedLength, label) {
  if (typeof value !== "string" || value.length < 1 || value.length > 88) {
    throw new TypeError(label + " must be canonical base58");
  }
  let number = 0n;
  for (const char of value) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) throw new TypeError(label + " must be canonical base58");
    number = number * 58n + BigInt(digit);
  }
  const bytes = [];
  while (number > 0n) {
    bytes.push(Number(number & 255n));
    number >>= 8n;
  }
  bytes.reverse();
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes++;
  const decoded = new Uint8Array(leadingZeroes + bytes.length);
  decoded.set(bytes, leadingZeroes);
  if (decoded.length !== expectedLength) {
    throw new TypeError(label + " must decode to exactly " + expectedLength + " bytes");
  }
  if (encodeBase58(decoded) !== value) throw new TypeError(label + " must be canonical base58");
  return decoded;
}

function encodeBase58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    number /= 58n;
    encoded = BASE58[remainder] + encoded;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded || "1";
}

function canonicalDomain(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 253 ||
      value !== value.toLowerCase() || value.includes("/") || value.includes("@") ||
      value.includes(":") || value.includes(" ")) {
    throw new TypeError("Wallet verification domain is invalid");
  }
  const url = new URL("https://" + value);
  if (url.hostname !== value || url.origin !== "https://" + value) {
    throw new TypeError("Wallet verification domain must be a canonical HTTPS hostname");
  }
  return value;
}

function canonicalTimestamp(value, label) {
  if (typeof value !== "string") throw new TypeError(label + " must be an ISO timestamp");
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
    throw new TypeError(label + " must be a canonical ISO timestamp");
  }
  return parsed;
}

function validateChallenge(challenge, owner, now) {
  if (!challenge || typeof challenge !== "object" || Array.isArray(challenge)) {
    throw new TypeError("A pending wallet ownership challenge is required");
  }
  const keys = Object.keys(challenge).sort().join(",");
  if (keys !== "challengeId,expiresAt,issuedAt,nonce,owner,sessionBinding,status") {
    throw new TypeError("Wallet ownership challenge shape is invalid");
  }
  if (challenge.status !== "pending" || challenge.owner !== owner ||
      typeof challenge.challengeId !== "string" || !UUID_PATTERN.test(challenge.challengeId) ||
      typeof challenge.nonce !== "string" || !NONCE_PATTERN.test(challenge.nonce) ||
      typeof challenge.sessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(challenge.sessionBinding)) {
    throw new Error("Wallet ownership challenge is not pending for this wallet");
  }
  const issuedAt = canonicalTimestamp(challenge.issuedAt, "Challenge issuedAt");
  const expiresAt = canonicalTimestamp(challenge.expiresAt, "Challenge expiresAt");
  if (expiresAt <= issuedAt || expiresAt - issuedAt > MAX_CHALLENGE_TTL_MS ||
      issuedAt > now + MAX_FUTURE_SKEW_MS || now >= expiresAt) {
    throw new Error("Wallet ownership challenge is expired or outside its validity window");
  }
  return { issuedAt, expiresAt };
}

/** Stable, human-readable payload. This signature proves wallet control only. */
export function buildWalletOwnershipMessage({ domain, challenge } = {}) {
  const host = canonicalDomain(domain);
  const owner = decodeBase58(challenge?.owner, 32, "Wallet address");
  const canonicalOwner = encodeBase58(owner);
  validateChallenge(challenge, canonicalOwner, Date.parse(challenge.issuedAt));
  return [
    "Solana Smart Bot wallet ownership verification",
    "Domain: " + host,
    "Wallet: " + canonicalOwner,
    "Challenge ID: " + challenge.challengeId,
    "Nonce: " + challenge.nonce,
    "Issued At: " + challenge.issuedAt,
    "Expires At: " + challenge.expiresAt,
    "Purpose: Verify wallet ownership only; this does not authorize transactions."
  ].join("\n");
}

/**
 * Verifies a wallet's Ed25519 signature over the exact server-issued challenge.
 * Challenge persistence and one-time consumption MUST be atomic at the caller.
 * This function never signs, builds, or submits a transaction.
 */
export async function verifyWalletOwnershipProof({
  domain, owner, message, signature, challenge, now = Date.now(),
  subtle = globalThis.crypto?.subtle
} = {}) {
  try {
    const host = canonicalDomain(domain);
    const publicKey = decodeBase58(owner, 32, "Wallet address");
    const canonicalOwner = encodeBase58(publicKey);
    if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Verification clock is invalid");
    validateChallenge(challenge, canonicalOwner, now);
    const expectedMessage = buildWalletOwnershipMessage({ domain: host, challenge });
    if (typeof message !== "string" || message !== expectedMessage) {
      return { ok: false, reason: "Signed wallet challenge message does not match the issued challenge" };
    }
    const signatureBytes = decodeBase58(signature, 64, "Wallet signature");
    if (!subtle || typeof subtle.importKey !== "function" || typeof subtle.verify !== "function") {
      return { ok: false, reason: "Ed25519 verification is unavailable; wallet ownership denied" };
    }
    let key;
    try {
      key = await subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    } catch {
      return { ok: false, reason: "Wallet public key could not be imported for Ed25519 verification" };
    }
    let valid = false;
    try {
      valid = await subtle.verify(
        { name: "Ed25519" }, key, signatureBytes, new TextEncoder().encode(expectedMessage)
      );
    } catch {
      return { ok: false, reason: "Ed25519 wallet signature verification failed" };
    }
    if (!valid) return { ok: false, reason: "Wallet signature is invalid" };
    return Object.freeze({
      ok: true,
      owner: canonicalOwner,
      challengeId: challenge.challengeId,
      verifiedAt: new Date(now).toISOString(),
      evidenceClass: "ed25519-wallet-ownership-challenge",
      transactionAuthorization: false,
      signingOrSubmission: false
    });
  } catch (error) {
    return { ok: false, reason: String(error?.message || "Wallet ownership proof is invalid") };
  }
}
