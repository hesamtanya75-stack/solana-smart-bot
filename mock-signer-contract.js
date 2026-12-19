import { createHash } from "node:crypto";
import { VersionedTransaction } from "@solana/web3.js";

/**
 * Test-only mock signer boundary.
 * Parses the serialized transaction itself. It never signs, authorizes,
 * submits, contacts RPC, or exposes a real signer method.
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

export function createMockSignerContract({ approvedProgramIds, expectedOrderDigest, expectedTransactionDigest } = {}) {
  if (!Array.isArray(approvedProgramIds) ||
      approvedProgramIds.length === 0 ||
      approvedProgramIds.length > 32 ||
      approvedProgramIds.some(id => typeof id !== "string" || !BASE58.test(id)) ||
      new Set(approvedProgramIds).size !== approvedProgramIds.length ||
      typeof expectedOrderDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedOrderDigest) ||
      typeof expectedTransactionDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedTransactionDigest)) {
    throw new TypeError("A non-empty test program policy and immutable SHA-256 order and transaction digests are required");
  }

  // Copy and freeze the policy at construction; caller mutation cannot change it.
  const policy = new Set(Object.freeze([...approvedProgramIds]));
  const capturedOrderDigest = expectedOrderDigest;
  const capturedTransactionDigest = expectedTransactionDigest;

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
          transaction.transactionBase64.length === 0 ||
          transaction.transactionBase64.length > 4096) {
        return reject("Transaction is not a bounded unsigned-only construction result");
      }

      let decoded;
      let serialized;
      try {
        serialized = Buffer.from(transaction.transactionBase64, "base64");
        if (serialized.toString("base64") !== transaction.transactionBase64) {
          return reject("Serialized transaction is not canonical base64");
        }
        decoded = VersionedTransaction.deserialize(serialized);
      } catch {
        return reject("Serialized transaction cannot be decoded");
      }

      const transactionDigest = createHash("sha256").update(serialized).digest("hex");
      const message = decoded.message;
      const signerCount = message.header.numRequiredSignatures;
      const signerKeys = message.staticAccountKeys.slice(0, signerCount).map(key => key.toBase58());
      if (decoded.signatures.length !== 1 ||
          decoded.signatures.some(signature => signature.some(byte => byte !== 0)) ||
          signerCount !== 1 ||
          signerKeys.length !== 1 ||
          signerKeys[0] !== transaction.owner ||
          !Array.isArray(message.compiledInstructions) ||
          message.compiledInstructions.length === 0 ||
          message.compiledInstructions.length > 64) {
        return reject("Serialized message is signed, has an unexpected signer set, or has no bounded instructions");
      }

      const derivedProgramIds = [];
      for (const instruction of message.compiledInstructions) {
        const program = message.staticAccountKeys[instruction.programIdIndex];
        if (!program) return reject("Instruction program index is invalid or not statically resolvable");
        const programId = program.toBase58();
        if (!policy.has(programId)) {
          return reject("Serialized transaction contains a program outside the independent test policy");
        }
        derivedProgramIds.push(programId);
      }

      // The caller list is only a consistency assertion; authorization decisions
      // are based on IDs independently derived from the serialized message.
      if (!Array.isArray(request.instructionProgramIds) ||
          request.instructionProgramIds.length !== derivedProgramIds.length ||
          request.instructionProgramIds.some((id, index) => id !== derivedProgramIds[index])) {
        return reject("Caller program list does not exactly match the serialized transaction message");
      }

      if (request.orderDigest !== capturedOrderDigest) {
        return reject("Order digest does not match the independently captured immutable order binding");
      }

      if (transactionDigest !== capturedTransactionDigest) {
        return reject("Serialized transaction digest does not match the independently captured immutable transaction binding");
      }

      return Object.freeze({
        ok: true,
        decision: "mock-contract-accepted-no-signature",
        authorization: false,
        signed: false,
        submitted: false,
        owner: transaction.owner,
        orderDigest: capturedOrderDigest,
        transactionDigest: capturedTransactionDigest,
        instructionProgramIds: Object.freeze(derivedProgramIds)
      });
    }
  });
}
