import test from "node:test";
import assert from "node:assert/strict";
import { advanceMonotonicAnchor } from "../solana-monotonic-anchor-provider.js";

const request = {
  scope: {
    providerId: "provider-candidate",
    policyId: "live-order-policy",
    environment: "isolated-test",
    clusterGenesisHash: "11111111111111111111111111111111"
  },
  expectedSequence: 4,
  nextSequence: 5,
  operationId: "operation-0005",
  requestDigest: "a".repeat(64)
};

function adapters(overrides = {}) {
  const calls = [];
  const authority = {
    async resolveOperation(input) {
      calls.push("authority.resolve");
      return {
        status: "not-found",
        sequence: request.expectedSequence,
        operationId: input.operationId,
        requestDigest: input.requestDigest,
        receipt: null
      };
    },
    async compareAndCommit(input) {
      calls.push("authority.commit");
      return {
        status: "committed",
        sequence: input.nextSequence,
        operationId: input.operationId,
        requestDigest: input.requestDigest,
        receipt: "authority-receipt-5"
      };
    },
    async verifyReceipt() {
      calls.push("authority.verify");
      return true;
    },
    async recordOperationEvidence(input) {
      calls.push("authority.recordEvidence");
      return {
        status: "recorded",
        operationId: input.operationId,
        requestDigest: input.requestDigest,
        sequence: input.sequence
      };
    },
    ...overrides.authority
  };
  const transparency = {
    async append() {
      calls.push("transparency.append");
      return {
        entryReference: "rekor-entry-5",
        inclusionProofReference: "rekor-inclusion-5"
      };
    },
    async verifyInclusion() {
      calls.push("transparency.verify");
      return true;
    },
    ...overrides.transparency
  };
  const witnessA = {
    witnessId: "witness-alpha",
    administrativeDomain: "witness-alpha.example",
    verifierKeyId: "alpha-key-01",
    async verifyAndRetain() {
      calls.push("witnessA.retain");
      return { checkpointReference: "alpha-checkpoint-5", checkpointDigest: "a".repeat(64) };
    },
    async verifyCheckpoint() {
      calls.push("witnessA.verify");
      return true;
    },
    ...overrides.witness
  };
  const witnessB = {
    witnessId: "witness-beta",
    administrativeDomain: "witness-beta.example",
    verifierKeyId: "beta-key-01",
    async verifyAndRetain() {
      calls.push("witnessB.retain");
      return { checkpointReference: "beta-checkpoint-5", checkpointDigest: "a".repeat(64) };
    },
    async verifyCheckpoint() {
      calls.push("witnessB.verify");
      return true;
    }
  };
  return { authority, transparency, witnesses: [witnessA, witnessB], calls };
}

test("valid monotonic advance requires verified authority, log, and witness evidence", async () => {
  const deps = adapters();
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.ok, true);
  assert.equal(result.status, "anchor-advance-witnessed");
  assert.equal(result.sequence, 5);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, true);
  assert.equal(result.execution, "not-authorized");
  assert.deepEqual(deps.calls, [
    "authority.resolve",
    "authority.commit",
    "authority.verify",
    "transparency.append",
    "transparency.verify",
    "witnessA.retain",
    "witnessB.retain",
    "witnessA.verify",
    "witnessB.verify",
    "authority.recordEvidence"
  ]);
});

test("original evidence references must be durably bound to the committed operation before success", async () => {
  const deps = adapters({
    authority: {
      async recordOperationEvidence(input) {
        deps.calls.push("authority.recordEvidence");
        assert.equal(input.operationId, request.operationId);
        assert.equal(input.requestDigest, request.requestDigest);
        assert.equal(input.sequence, request.nextSequence);
        assert.equal(input.entryReference, "rekor-entry-5");
        assert.equal(input.inclusionProofReference, "rekor-inclusion-5");
        assert.equal(input.checkpointReferences.length, 2);
        return false;
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, true);
  assert.equal(result.execution, "not-authorized");
});

test("missing durable evidence binding capability is rejected before adapter access", async () => {
  const deps = adapters();
  delete deps.authority.recordOperationEvidence;
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "rejected");
  assert.equal(result.execution, "not-authorized");
  assert.deepEqual(deps.calls, []);
});

test("non-monotonic and malformed scopes are rejected before adapter access", async () => {
  const deps = adapters();
  const result = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    nextSequence: request.expectedSequence
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "rejected");
  assert.equal(result.authorityCommitStatus, "not-attempted");
  assert.deepEqual(deps.calls, []);

  const badScope = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    scope: { ...request.scope, environment: "production", unexpected: true }
  });
  assert.equal(badScope.ok, false);
  assert.deepEqual(deps.calls, []);
});

test("one witness cannot satisfy the required two-witness quorum", async () => {
  const deps = adapters();
  const result = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    witnesses: [deps.witnesses[0]]
  });
  assert.equal(result.status, "rejected");
  assert.equal(result.execution, "not-authorized");
  assert.deepEqual(deps.calls, []);
});

test("witnesses sharing an administrative domain or verifier key are rejected", async () => {
  const duplicateDomain = adapters();
  duplicateDomain.witnesses[1].administrativeDomain = duplicateDomain.witnesses[0].administrativeDomain;
  const domainResult = await advanceMonotonicAnchor({ ...request, ...duplicateDomain });
  assert.equal(domainResult.status, "rejected");
  assert.deepEqual(duplicateDomain.calls, []);

  const duplicateKey = adapters();
  duplicateKey.witnesses[1].verifierKeyId = duplicateKey.witnesses[0].verifierKeyId;
  const keyResult = await advanceMonotonicAnchor({ ...request, ...duplicateKey });
  assert.equal(keyResult.status, "rejected");
  assert.deepEqual(duplicateKey.calls, []);
});

test("different checkpoint bodies from the two witnesses remain pending", async () => {
  const deps = adapters();
  deps.witnesses[1].verifyAndRetain = async () => {
    deps.calls.push("witnessB.retain");
    return { checkpointReference: "witnessB-checkpoint", checkpointDigest: "b".repeat(64) };
  };
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(deps.calls.includes("witnessA.verify"), false);
  assert.equal(deps.calls.includes("witnessB.verify"), false);
});

test("second witness failure leaves the anchor pending and unauthorized", async () => {
  const deps = adapters();
  deps.witnesses[1].verifyCheckpoint = async () => {
    deps.calls.push("witnessB.verify");
    return false;
  };
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(deps.calls.includes("witnessA.verify"), true);
  assert.equal(deps.calls.includes("witnessB.verify"), true);
});

test("scope accessors are rejected without invoking their getter", async () => {
  const deps = adapters();
  let getterCalls = 0;
  const scope = { ...request.scope };
  Object.defineProperty(scope, "providerId", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return request.scope.providerId;
    }
  });

  const result = await advanceMonotonicAnchor({ ...request, scope, ...deps });
  assert.equal(result.status, "rejected");
  assert.equal(getterCalls, 0);
  assert.deepEqual(deps.calls, []);
});

test("hostile scope proxy reflection failures are rejected before adapter access", async () => {
  const deps = adapters();
  const scope = new Proxy({ ...request.scope }, {
    getPrototypeOf() {
      throw new Error("hostile proxy trap");
    }
  });

  const result = await advanceMonotonicAnchor({ ...request, scope, ...deps });
  assert.equal(result.status, "rejected");
  assert.equal(result.authorityCommitStatus, "not-attempted");
  assert.deepEqual(deps.calls, []);
});

test("authority timeout is ambiguous and never reported as accepted", async () => {
  const deps = adapters({
    authority: {
      async compareAndCommit() {
        deps.calls.push("authority.commit");
        throw new Error("timeout");
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitStatus, "unknown");
  assert.equal(result.execution, "not-authorized");
  assert.deepEqual(deps.calls, ["authority.resolve", "authority.commit", "authority.resolve"]);
});

test("operation ID bound to a different digest is rejected before authority mutation", async () => {
  const deps = adapters({
    authority: {
      async resolveOperation(input) {
        deps.calls.push("authority.resolve");
        return {
          status: "conflict",
          sequence: request.nextSequence,
          operationId: input.operationId,
          requestDigest: "b".repeat(64),
          receipt: null
        };
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.ok, false);
  assert.equal(result.status, "rejected");
  assert.equal(result.execution, "not-authorized");
  assert.deepEqual(deps.calls, ["authority.resolve"]);
});

test("existing committed operation is resolved without a second compare-and-commit", async () => {
  const deps = adapters({
    authority: {
      async resolveOperation(input) {
        deps.calls.push("authority.resolve");
        return {
          status: "committed",
          sequence: request.nextSequence,
          operationId: input.operationId,
          requestDigest: input.requestDigest,
          receipt: "authority-receipt-5"
        };
      },
      async compareAndCommit() {
        deps.calls.push("authority.commit");
        throw new Error("must not recommit an existing operation");
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.ok, false);
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.match(result.reason, /original transparency and witness references/i);
  assert.equal(result.execution, "not-authorized");
  assert.equal(deps.calls.includes("authority.commit"), false);
  assert.equal(deps.calls.includes("transparency.append"), false);
  assert.equal(deps.calls.some(call => call.startsWith("witness.")), false);
});

test("lost commit acknowledgement is recovered only by authoritative operation lookup", async () => {
  const deps = adapters({
    authority: {
      async resolveOperation(input) {
        deps.calls.push("authority.resolve");
        if (deps.calls.filter(call => call === "authority.resolve").length === 1) {
          return {
            status: "not-found",
            sequence: request.expectedSequence,
            operationId: input.operationId,
            requestDigest: input.requestDigest,
            receipt: null
          };
        }
        return {
          status: "committed",
          sequence: request.nextSequence,
          operationId: input.operationId,
          requestDigest: input.requestDigest,
          receipt: "recovered-authority-receipt"
        };
      },
      async compareAndCommit() {
        deps.calls.push("authority.commit");
        throw new Error("response lost after durable commit");
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.ok, true);
  assert.equal(result.authorityReceipt, "recovered-authority-receipt");
  assert.equal(result.execution, "not-authorized");
  assert.deepEqual(deps.calls.slice(0, 3), [
    "authority.resolve",
    "authority.commit",
    "authority.resolve"
  ]);
});

test("unverifiable authority receipt stops before transparency publication", async () => {
  const deps = adapters({
    authority: { async verifyReceipt() { return false; } }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, false);
  assert.equal(deps.calls.includes("transparency.append"), false);
});

test("transparency publication failure remains pending after authority commit", async () => {
  const deps = adapters({
    transparency: {
      async append() {
        throw new Error("log unavailable");
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.witnessVerified, false);
});

test("invalid inclusion proof blocks witness acceptance", async () => {
  const deps = adapters({
    transparency: { async verifyInclusion() { return false; } }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.transparencyVerified, false);
  assert.equal(deps.calls.includes("witnessA.retain"), false);
});

test("unavailable or invalid witness checkpoint never completes the anchor advance", async () => {
  const unavailable = adapters({
    witness: {
      async verifyAndRetain() {
        throw new Error("witness unavailable");
      }
    }
  });
  const pending = await advanceMonotonicAnchor({ ...request, ...unavailable });
  assert.equal(pending.status, "pending");
  assert.equal(pending.authorityCommitted, true);
  assert.equal(pending.witnessVerified, false);

  const invalid = adapters({
    witness: { async verifyCheckpoint() { return false; } }
  });
  const rejected = await advanceMonotonicAnchor({ ...request, ...invalid });
  assert.equal(rejected.status, "pending");
  assert.equal(rejected.transparencyVerified, true);
  assert.equal(rejected.witnessVerified, false);
});

test("missing real adapter capabilities fail closed", async () => {
  const result = await advanceMonotonicAnchor({
    ...request,
    authority: {},
    transparency: {},
    witnesses: [{}, {}]
  });
  assert.equal(result.status, "rejected");
  assert.equal(result.execution, "not-authorized");
});

test("non-string identifiers are rejected without coercion", async () => {
  const deps = adapters();
  const hostile = {
    toString() {
      throw new Error("coercion must not run");
    }
  };

  const badOperation = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    operationId: hostile
  });
  assert.equal(badOperation.status, "rejected");
  assert.deepEqual(deps.calls, []);

  const badDigest = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    requestDigest: hostile
  });
  assert.equal(badDigest.status, "rejected");
  assert.deepEqual(deps.calls, []);
});

test("adapter accessors are rejected without invoking their getters", async () => {
  const deps = adapters();
  let getterCalls = 0;
  const authority = { ...deps.authority };
  Object.defineProperty(authority, "compareAndCommit", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return deps.authority.compareAndCommit;
    }
  });

  const result = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    authority
  });
  assert.equal(result.status, "rejected");
  assert.equal(getterCalls, 0);
  assert.deepEqual(deps.calls, []);
});

test("hostile adapter proxy reflection failures are rejected before adapter calls", async () => {
  const deps = adapters();
  const authority = new Proxy(deps.authority, {
    getOwnPropertyDescriptor() {
      throw new Error("hostile adapter proxy trap");
    }
  });

  const result = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    authority
  });
  assert.equal(result.status, "rejected");
  assert.equal(result.authorityCommitStatus, "not-attempted");
  assert.deepEqual(deps.calls, []);
});


test("hostile authority response accessors are rejected without invoking getters", async () => {
  const deps = adapters();
  let getterCalls = 0;
  const result = await advanceMonotonicAnchor({
    ...request,
    ...deps,
    authority: {
      ...deps.authority,
      async compareAndCommit() {
        return Object.defineProperty({}, "status", {
          enumerable: true,
          get() {
            getterCalls += 1;
            throw new Error("hostile authority response getter");
          }
        });
      }
    }
  });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitStatus, "unknown");
  assert.equal(result.authorityCommitted, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(getterCalls, 0);
  assert.equal(deps.calls.includes("transparency.append"), false);
});

test("mismatched authority commit metadata remains ambiguous and is not published", async () => {
  const deps = adapters({
    authority: {
      async compareAndCommit(input) {
        return {
          status: "committed",
          sequence: input.nextSequence,
          operationId: "different-operation",
          requestDigest: input.requestDigest,
          receipt: "authority-receipt-5"
        };
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitStatus, "unknown");
  assert.equal(result.authorityCommitted, false);
  assert.equal(result.transparencyVerified, false);
  assert.equal(result.execution, "not-authorized");
  assert.equal(deps.calls.includes("transparency.append"), false);
});

test("hostile transparency response proxies fail closed before witness access", async () => {
  const deps = adapters({
    transparency: {
      async append() {
        return new Proxy({}, {
          ownKeys() {
            throw new Error("hostile transparency response proxy");
          }
        });
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(deps.calls.includes("witnessA.retain"), false);
});

test("hostile witness response accessors are rejected without invoking getters", async () => {
  const deps = adapters({
    witness: {
      async verifyAndRetain() {
        const response = {};
        Object.defineProperty(response, "checkpointReference", {
          enumerable: true,
          get() {
            throw new Error("hostile witness response getter");
          }
        });
        return response;
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, false);
});

test("successful result uses the validated authority copy, not a raw proxy getter", async () => {
  const deps = adapters();
  const authority = {
    ...deps.authority,
    async compareAndCommit(input) {
      const response = {
        status: "committed",
        sequence: input.nextSequence,
        operationId: input.operationId,
        requestDigest: input.requestDigest,
        receipt: "validated-authority-receipt"
      };
      return new Proxy(response, {
        get(target, key, receiver) {
          if (key === "receipt") throw new Error("raw response getter must not run");
          return Reflect.get(target, key, receiver);
        }
      });
    }
  };

  const result = await advanceMonotonicAnchor({ ...request, ...deps, authority });
  assert.equal(result.ok, true);
  assert.equal(result.authorityReceipt, "validated-authority-receipt");
});

test("successful result uses validated transparency references, not raw proxy getters", async () => {
  const deps = adapters();
  const transparency = {
    ...deps.transparency,
    async append() {
      const response = {
        entryReference: "validated-log-entry",
        inclusionProofReference: "validated-inclusion-proof"
      };
      return new Proxy(response, {
        get(target, key, receiver) {
          if (key === "entryReference" || key === "inclusionProofReference") {
            throw new Error("raw response getter must not run");
          }
          return Reflect.get(target, key, receiver);
        }
      });
    }
  };

  const result = await advanceMonotonicAnchor({ ...request, ...deps, transparency });
  assert.equal(result.ok, true);
  assert.equal(result.transparencyEntryReference, "validated-log-entry");
  assert.equal(result.inclusionProofReference, "validated-inclusion-proof");
});


test("committed retry re-verifies the original evidence without publishing or retaining new evidence", async () => {
  const deps = adapters({
    authority: {
      async resolveOperation(input) {
        deps.calls.push("authority.resolve");
        return {
          status: "committed",
          sequence: request.nextSequence,
          operationId: input.operationId,
          requestDigest: input.requestDigest,
          receipt: "authority-receipt-5"
        };
      },
      async resolveOperationEvidence(input) {
        deps.calls.push("authority.resolveEvidence");
        assert.equal(input.operationId, request.operationId);
        assert.equal(input.receipt, "authority-receipt-5");
        return {
          entryReference: "original-log-entry-5",
          inclusionProofReference: "original-inclusion-proof-5",
          checkpointReferences: [
            {
              witnessId: "witness-alpha",
              administrativeDomain: "witness-alpha.example",
              verifierKeyId: "alpha-key-01",
              checkpointReference: "original-alpha-checkpoint-5",
              checkpointDigest: "c".repeat(64)
            },
            {
              witnessId: "witness-beta",
              administrativeDomain: "witness-beta.example",
              verifierKeyId: "beta-key-01",
              checkpointReference: "original-beta-checkpoint-5",
              checkpointDigest: "c".repeat(64)
            }
          ]
        };
      }
    }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.ok, true);
  assert.equal(result.status, "anchor-advance-witnessed");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, true);
  assert.equal(result.transparencyEntryReference, "original-log-entry-5");
  assert.equal(result.checkpointReferences[0].checkpointReference, "original-alpha-checkpoint-5");
  assert.equal(result.checkpointReferences[1].checkpointReference, "original-beta-checkpoint-5");
  assert.equal(result.execution, "not-authorized");
  assert.equal(deps.calls.includes("authority.commit"), false);
  assert.equal(deps.calls.includes("transparency.append"), false);
  assert.equal(deps.calls.some(call => call.endsWith(".retain")), false);
  assert.equal(deps.calls.filter(call => call.endsWith(".verify")).length, 4);
});


function committedEvidenceOverrides(evidenceOverrides = {}) {
  return {
    authority: {
      async resolveOperation(input) {
        return {
          status: "committed",
          sequence: request.nextSequence,
          operationId: input.operationId,
          requestDigest: input.requestDigest,
          receipt: "authority-receipt-5"
        };
      },
      async resolveOperationEvidence() {
        return {
          entryReference: "original-log-entry-5",
          inclusionProofReference: "original-inclusion-proof-5",
          checkpointReferences: [
            {
              witnessId: "witness-alpha",
              administrativeDomain: "witness-alpha.example",
              verifierKeyId: "alpha-key-01",
              checkpointReference: "original-alpha-checkpoint-5",
              checkpointDigest: "d".repeat(64)
            },
            {
              witnessId: "witness-beta",
              administrativeDomain: "witness-beta.example",
              verifierKeyId: "beta-key-01",
              checkpointReference: "original-beta-checkpoint-5",
              checkpointDigest: "d".repeat(64)
            }
          ],
          ...evidenceOverrides
        };
      }
    }
  };
}

test("committed retry rejects recovered transparency evidence that fails inclusion verification", async () => {
  const deps = adapters({
    ...committedEvidenceOverrides(),
    transparency: { async verifyInclusion() { deps.calls.push("transparency.verify"); return false; } }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, false);
  assert.equal(deps.calls.some(call => call.startsWith("witness.")), false);
  assert.equal(deps.calls.includes("transparency.append"), false);
});

test("committed retry rejects checkpoint references not bound to the pinned witness identities", async () => {
  const overrides = committedEvidenceOverrides();
  overrides.authority.resolveOperationEvidence = async () => ({
    entryReference: "original-log-entry-5",
    inclusionProofReference: "original-inclusion-proof-5",
    checkpointReferences: [
      {
        witnessId: "witness-alpha",
        administrativeDomain: "witness-alpha.example",
        verifierKeyId: "alpha-key-01",
        checkpointReference: "original-alpha-checkpoint-5",
        checkpointDigest: "e".repeat(64)
      },
      {
        witnessId: "untrusted-witness",
        administrativeDomain: "witness-beta.example",
        verifierKeyId: "beta-key-01",
        checkpointReference: "original-beta-checkpoint-5",
        checkpointDigest: "e".repeat(64)
      }
    ]
  });
  const deps = adapters(overrides);
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, false);
  assert.equal(deps.calls.includes("witnessA.verify"), false);
  assert.equal(deps.calls.includes("transparency.append"), false);
});

test("committed retry remains pending when an original witness signature cannot be re-verified", async () => {
  const deps = adapters({
    ...committedEvidenceOverrides(),
    witness: { async verifyCheckpoint() { deps.calls.push("witnessA.verify"); return false; } }
  });
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, false);
  assert.equal(deps.calls.includes("transparency.append"), false);
  assert.equal(deps.calls.includes("witnessA.retain"), false);
});


test("committed retry fails closed when original evidence lookup is unavailable", async () => {
  const overrides = committedEvidenceOverrides();
  overrides.authority.resolveOperationEvidence = async () => {
    throw new Error("original evidence store unavailable");
  };
  const deps = adapters(overrides);
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, false);
  assert.equal(result.witnessVerified, false);
  assert.equal(deps.calls.includes("authority.commit"), false);
  assert.equal(deps.calls.includes("transparency.append"), false);
  assert.equal(deps.calls.some(call => call.startsWith("witness.")), false);
});


test("committed retry rejects witness checkpoints that do not share one checkpoint body before verification", async () => {
  const overrides = committedEvidenceOverrides();
  overrides.authority.resolveOperationEvidence = async () => ({
    entryReference: "original-log-entry-5",
    inclusionProofReference: "original-inclusion-proof-5",
    checkpointReferences: [
      {
        witnessId: "witness-alpha",
        administrativeDomain: "witness-alpha.example",
        verifierKeyId: "alpha-key-01",
        checkpointReference: "original-alpha-checkpoint-5",
        checkpointDigest: "f".repeat(64)
      },
      {
        witnessId: "witness-beta",
        administrativeDomain: "witness-beta.example",
        verifierKeyId: "beta-key-01",
        checkpointReference: "original-beta-checkpoint-5",
        checkpointDigest: "a".repeat(64)
      }
    ]
  });
  const deps = adapters(overrides);
  const result = await advanceMonotonicAnchor({ ...request, ...deps });
  assert.equal(result.status, "pending");
  assert.equal(result.authorityCommitted, true);
  assert.equal(result.transparencyVerified, true);
  assert.equal(result.witnessVerified, false);
  assert.equal(deps.calls.some(call => call.startsWith("witness")), false);
  assert.equal(deps.calls.includes("transparency.append"), false);
});
