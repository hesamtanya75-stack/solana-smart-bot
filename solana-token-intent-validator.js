import { PublicKey } from "@solana/web3.js";
import { STANDARD_TOKEN_PROGRAM_IDS } from "./solana-token-instruction-decoder.js";

const REQUIRED_FIELDS = Object.freeze([
  "tokenProgramId",
  "source",
  "mint",
  "destination",
  "authority",
  "amountAtomic",
  "decimals"
]);
function isPublicKey(value) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  try {
    return new PublicKey(value).toBytes().length === 32;
  } catch {
    return false;
  }
}
const POSITIVE_ATOMIC = /^[1-9][0-9]{0,39}$/;

function failure(reason) {
  return Object.freeze({
    ok: false,
    intentBindingVerified: false,
    semanticVerification: false,
    authorization: false,
    execution: "not-authorized",
    signed: false,
    submitted: false,
    reason
  });
}

/**
 * Bind a narrowly decoded TransferChecked instruction to a frozen order intent.
 * This is an offline comparison only: it does not authenticate the intent's
 * origin, derive instruction metadata from a compiled message, verify accounts
 * on-chain, inspect CPI, or authorize signing/submission.
 */
export function bindTransferCheckedToIntent(decoded, intent) {
  if (!decoded || typeof decoded !== "object" || decoded.ok !== true ||
      decoded.kind !== "spl-token-transfer-checked" ||
      decoded.semanticVerification !== "decoded-standard-instruction-only") {
    return failure("A successful narrow TransferChecked decode is required");
  }
  if (!intent || typeof intent !== "object" || Array.isArray(intent) ||
      !Object.isFrozen(intent)) {
    return failure("Order intent must be a frozen, flat object");
  }
  const keys = Object.keys(intent);
  if (keys.length !== REQUIRED_FIELDS.length ||
      REQUIRED_FIELDS.some(field => !Object.prototype.hasOwnProperty.call(intent, field)) ||
      keys.some(field => !REQUIRED_FIELDS.includes(field))) {
    return failure("Order intent fields are incomplete or contain unsupported fields");
  }
  if (!STANDARD_TOKEN_PROGRAM_IDS.includes(intent.tokenProgramId) ||
      !isPublicKey(intent.source) ||
      !isPublicKey(intent.mint) ||
      !isPublicKey(intent.destination) ||
      !isPublicKey(intent.authority) ||
      intent.source === intent.destination ||
      !POSITIVE_ATOMIC.test(intent.amountAtomic) ||
      !Number.isInteger(intent.decimals) ||
      intent.decimals < 0 || intent.decimals > 255) {
    return failure("Order intent contains malformed or unsupported values");
  }

  for (const field of REQUIRED_FIELDS) {
    if (decoded[field] !== intent[field]) {
      return failure("Decoded instruction does not exactly match the order intent: " + field);
    }
  }

  return Object.freeze({
    ok: true,
    mode: "offline-transfer-checked-intent-binding-only",
    intentBindingVerified: true,
    matchedFields: REQUIRED_FIELDS,
    semanticVerification: "decoded-instruction-matched-frozen-intent",
    accountStateVerified: false,
    associatedTokenAddressVerified: false,
    programDeploymentVerified: false,
    cpiBehaviorVerified: false,
    intentOriginAuthenticated: false,
    authorization: false,
    execution: "not-authorized",
    signed: false,
    submitted: false
  });
}
