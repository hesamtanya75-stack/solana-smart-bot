/**
 * Test-only mock signer boundary.
 *
 * This module never creates a cryptographic signature, never contacts an RPC
 * endpoint, and never authorizes execution. The supplied program policy is
 * captured at factory construction and is independent of caller order data.
 * Production signer integration is intentionally not implemented here.
 */
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function reject(reason) {
  return Object.freeze({
    ok: false,
    decision: "mock-contract-rejected",
    authorization: false,
    signed: false,
    submitted: false,
    reason
  });
}

export function createMockSignerContract({ approvedProgramIds } = {}) {
  if (!Array.isArray(approvedProgramIds) ||
      approvedProgramIds.length === 0 ||
      approvedProgramIds.length > 32 ||
      approvedProgramIds.some(id => typeof id !== "string" || !BASE58.test(id)) ||
      new Set(approvedProgramIds).size !== approvedProgramIds.length) {
    throw new TypeError("A non-empty, unique, bounded test program policy is required");
  }

  const policy = new Set(approvedProgramIds);

  return Object.freeze({
    validate(request) {
      if (!request || typeof request !== "object" || Array.isArray(request)) {
        return reject("Mock signer request is missing or malformed");
      }
      const transaction = request.transaction;
      if (!transaction || typeof transaction !== "object" ||
          transaction.ok !== true ||
          transaction.mode !== "unsigned-swap-construction-only" ||
          transaction.execution !== "not-authorized" ||
          transaction.authorization !== false ||
          transaction.signed !== false ||
          transaction.submitted !== false ||
          typeof transaction.owner !== "string" || !BASE58.test(transaction.owner) ||
          !Array.isArray(transaction.signerPublicKeys) ||
          transaction.signerPublicKeys.length !== 1 ||
          transaction.signerPublicKeys[0] !== transaction.owner ||
          typeof transaction.transactionBase64 !== "string" ||
          !BASE64.test(transaction.transactionBase64) ||
          transaction.transactionBase64.length === 0) {
        return reject("Transaction is not a valid unsigned-only construction result");
      }
      if (!Array.isArray(request.instructionProgramIds) ||
          request.instructionProgramIds.length === 0 ||
          request.instructionProgramIds.length > 64 ||
          request.instructionProgramIds.some(id =>
            typeof id !== "string" || !policy.has(id))) {
        return reject("Instruction program set is missing, malformed, or outside the independent test policy");
      }
      if (typeof request.orderDigest !== "string" ||
          !/^[a-f0-9]{64}$/.test(request.orderDigest)) {
        return reject("A SHA-256 order digest is required");
      }
      // Acceptance means only that the mock interface contract is well-formed.
      // It is deliberately not an authorization decision or a signature.
      return Object.freeze({
        ok: true,
        decision: "mock-contract-accepted-no-signature",
        authorization: false,
        signed: false,
        submitted: false,
        owner: transaction.owner,
        orderDigest: request.orderDigest,
        instructionProgramIds: Object.freeze([...request.instructionProgramIds])
      });
    }
  });
}
