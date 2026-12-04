import { validateAuthenticatedHistoricalTokenAccountStateEvidence } from "./authenticated-historical-token-account-state-evidence.mjs";
import { decodeHistoricalSplTokenAccountState } from "./historical-spl-token-account-decoder.mjs";

function snapshot(value, limits = { nodes: 0 }) {
  const maxNodes = 30000;
  const maxDepth = 12;
  const maxTotalStringBytes = 4 * 1024 * 1024;
  function visit(input, depth) {
    limits.nodes += 1;
    if (limits.nodes > maxNodes || depth > maxDepth) throw new Error("evidence snapshot limit exceeded");
    if (input === null || typeof input === "boolean" || typeof input === "number") return input;
    if (typeof input === "string") {
      limits.stringBytes = (limits.stringBytes ?? 0) + Buffer.byteLength(input, "utf8");
      if (limits.stringBytes > maxTotalStringBytes) throw new Error("evidence string data exceeds size limit");
      return input;
    }
    if (typeof input !== "object") throw new Error("evidence contains unsupported values");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("evidence array is not plain");
      const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > 4096) throw new Error("evidence array length is invalid");
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) throw new Error("evidence array is sparse or decorated");
      const copy = [];
      for (let index = 0; index < length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("evidence array contains an accessor or hole");
        copy.push(visit(descriptor.value, depth + 1));
      }
      return copy;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("evidence record is not plain");
    const keys = Reflect.ownKeys(input);
    if (keys.length > 64 || keys.some(key => typeof key !== "string")) throw new Error("evidence record has unsupported keys");
    const copy = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("evidence record contains an accessor or hidden field");
      copy[key] = visit(descriptor.value, depth + 1);
    }
    return copy;
  }
  return visit(value, 0);
}

function reject(reason, authentication = null) {
  return Object.freeze({
    schema: "solana-authenticated-historical-spl-token-observation/v1",
    status: "rejected",
    operatorAttestationAuthenticated: authentication?.operatorAttestationAuthenticated === true,
    rootedSlotContinuityVerified: authentication?.rootedSlotContinuityVerified === true,
    structuralValidation: authentication?.structuralValidation === true,
    verified: false,
    historicalAccountStateVerified: false,
    reason,
    ...(authentication ? { authentication } : {})
  });
}

/**
 * Joins a pinned, signed capture-manifest attestation to decoded classic SPL
 * token-account pre/write/post observations. This is not independent proof
 * of provider event completeness or historical ledger provenance.
 */
export function inspectAuthenticatedHistoricalSplTokenAccountEvidence(
  evidence, manifest, trust, expected = {}
) {
  try {
    const safeEvidence = snapshot(evidence);
    const safeManifest = snapshot(manifest);
    const safeTrust = snapshot(trust);
    const safeExpected = snapshot(expected);
    const authentication = validateAuthenticatedHistoricalTokenAccountStateEvidence(
      safeEvidence, safeManifest, safeTrust, safeExpected
    );
    if (authentication.operatorAttestationAuthenticated !== true ||
        authentication.rootedSlotContinuityVerified !== true ||
        authentication.structuralValidation !== true ||
        authentication.verified !== false) {
      return reject("historical-capture-authentication-or-structure-rejected", authentication);
    }

    const accounts = safeEvidence.accounts.map(account => {
      const decode = (state, label) => {
        const result = decodeHistoricalSplTokenAccountState(state);
        if (result.status !== "decoded-observation-not-authenticated" || result.verified !== false) {
          throw new Error(label + "-state-decode-failed:" + (result.reason || result.status));
        }
        return result;
      };
      const preState = decode(account.preState, "pre");
      const writes = account.writes.map(write => Object.freeze({
        writeVersion: write.writeVersion,
        state: decode(write.state, "write")
      }));
      const postState = decode(account.postState, "post");
      return Object.freeze({
        accountPubkey: account.pubkey,
        preState,
        writes: Object.freeze(writes),
        postState
      });
    });

    return Object.freeze({
      schema: "solana-authenticated-historical-spl-token-observation/v1",
      status: "signed-operator-attestation-with-decoded-token-account-observations",
      operatorAttestationAuthenticated: true,
      rootedSlotContinuityVerified: true,
      structuralValidation: true,
      verified: false,
      historicalAccountStateVerified: false,
      transactionSignature: authentication.transactionSignature,
      transactionSlot: authentication.transactionSlot,
      transactionIndex: authentication.transactionIndex,
      transactionBlockhash: authentication.transactionBlockhash,
      rootedSlot: authentication.rootedSlot,
      streamId: authentication.streamId,
      accountCount: accounts.length,
      accounts: Object.freeze(accounts),
      limitations: Object.freeze([
        ...authentication.limitations,
        "classic-spl-token-layout-decoding-is-not-independent-ledger-verification",
        "signed-operator-attestation-does-not-prove-validator-event-completeness",
        "token-owner-fields-are-decoded-observations-not-authenticated-authority"
      ])
    });
  } catch (error) {
    return reject(error instanceof Error ? error.message : "authenticated-token-observation-failed");
  }
}
