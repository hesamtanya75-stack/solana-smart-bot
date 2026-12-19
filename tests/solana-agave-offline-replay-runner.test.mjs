import test from "node:test";
import assert from "node:assert/strict";
import {
  PINNED_AGAVE_OFFLINE_REPLAY_COMMIT,
  buildAgaveHistoricalReplayArtifactFromCapture,
  runAgaveOfflineHistoricalReplay
} from "../solana-agave-offline-replay-runner.js";

const digest = "a".repeat(64);
const request = {
  agaveCommit: PINNED_AGAVE_OFFLINE_REPLAY_COMMIT,
  genesisHash: "G".repeat(44),
  rootSlot: 100,
  targetSlot: 102,
  expectedTargetBankHash: "b".repeat(64),
  targetSignature: "z".repeat(87),
  expectedTransactionIndex: 7,
  expectedTargetBlockId: "G".repeat(44),
  expectedRecentBlockhash: "G".repeat(44),
  expectedTaskIds: ["4", "5"]
};
const runtime = {
  commit: PINNED_AGAVE_OFFLINE_REPLAY_COMMIT,
  binarySha256: digest,
  featureSetDigest: "c".repeat(64)
};
const snapshot = {
  rootSlot: 100,
  genesisHash: request.genesisHash,
  bankHash: "d".repeat(64),
  provenanceDigest: "e".repeat(64)
};
const programVersions = [{
  programId: request.genesisHash,
  deploymentSlot: 90,
  executableSha256: digest,
  programDataSha256: null
}];
const replayResult = {
  programVersions,
  manifestDigest: "f".repeat(64),
  targetBankHash: request.expectedTargetBankHash,
  schedulerDrained: true,
  slotReplayVerified: true,
  bankHashVerified: true,
  canonicalLedger: {
    readOnly: true,
    rpcFallbackUsed: false,
    allAncestorSlotsComplete: true,
    interSlotChecksPassed: true,
    targetSlotComplete: true,
    targetTransaction: {
      slot: 102,
      signature: request.targetSignature,
      transactionIndex: 7,
      blockId: request.expectedTargetBlockId,
      recentBlockhash: request.expectedRecentBlockhash
    }
  }
};
const completion = taskId => ({
  taskId,
  transactionIndex: Number(taskId),
  transactionIdentity: `signature-${taskId}`,
  outcome: "succeeded",
  trace: [{ traceIndex: 0, programId: "program" }]
});
function adapter(overrides = {}) {
  return {
    mode: "offline",
    async getRuntimeIdentity() { return runtime; },
    async verifySnapshot() { return snapshot; },
    async replayRange({ onTaskCompletion }) {
      onTaskCompletion(completion("5"));
      onTaskCompletion(completion("4"));
      return replayResult;
    },
    ...overrides
  };
}

test("offline runner emits out-of-order task completions in canonical order", async () => {
  const result = await runAgaveOfflineHistoricalReplay({ adapter: adapter(), request });
  assert.equal(result.ok, true);
  assert.deepEqual(result.records.map(record => record.taskId), ["4", "5"]);
  assert.equal(result.replay.ancestorStartSlot, 101);
  assert.equal(result.replay.ancestorEndSlot, 102);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("runner refuses adapters that are not explicitly offline", async () => {
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({ mode: "live" }),
    request
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /offline replay/i);
});

test("runner refuses an unpinned runtime binary", async () => {
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async getRuntimeIdentity() { return { ...runtime, commit: "0".repeat(40) }; }
    }),
    request
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /identity/i);
});

test("runner fails closed when a task completion is missing", async () => {
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange({ onTaskCompletion }) {
        onTaskCompletion(completion("4"));
        return replayResult;
      }
    }),
    request
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /missing/i);
});

test("runner fails closed when the canonical bank hash differs", async () => {
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange({ onTaskCompletion }) {
        onTaskCompletion(completion("4"));
        onTaskCompletion(completion("5"));
        return { ...replayResult, targetBankHash: "0".repeat(64) };
      }
    }),
    request
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /bank-hash/i);
});

test("runner propagates collector callback failures", async () => {
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange({ onTaskCompletion }) {
        onTaskCompletion(completion("4"));
        onTaskCompletion(completion("4"));
        return replayResult;
      }
    }),
    request
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /duplicate/i);
});

test("runner refuses malformed task order and a different Agave pin", async () => {
  const badOrder = await runAgaveOfflineHistoricalReplay({
    adapter: adapter(),
    request: { ...request, expectedTaskIds: ["5", "4"] }
  });
  assert.equal(badOrder.ok, false);
  const badPin = await runAgaveOfflineHistoricalReplay({
    adapter: adapter(),
    request: { ...request, agaveCommit: "0".repeat(40) }
  });
  assert.equal(badPin.ok, false);
});


test("caller cannot replace the canonical ledger task IDs through collector limits", async () => {
  let replayCalled = false;
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange(args) {
        replayCalled = true;
        return adapter().replayRange(args);
      }
    }),
    request,
    collectorLimits: { expectedTaskIds: ["4"] }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /collector limits/i);
  assert.equal(replayCalled, false);
});

test("runner rejects a malformed cluster genesis hash before adapter access", async () => {
  let adapterCalled = false;
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async getRuntimeIdentity() {
        adapterCalled = true;
        return runtime;
      }
    }),
    request: { ...request, genesisHash: "not-a-solana-public-key" }
  });
  assert.equal(result.ok, false);
  assert.equal(adapterCalled, false);
});

test("runner rejects collector limits above hard resource caps", async () => {
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter(),
    request,
    collectorLimits: { maxTotalBytes: 1024 * 1024 * 1024 }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /hard caps/);
});

test("runner rejects collector task caps smaller than the canonical task set", async () => {
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter(),
    request,
    collectorLimits: { maxTasks: 1 }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /hard caps/);
});


test("runner accepts fork-scoped canonical task references with reused task indexes", async () => {
  const slotRequest = {
    ...request,
    expectedTaskIds: [{ slot: 101, taskId: "4" }, { slot: 102, taskId: "4" }]
  };
  const slotAdapter = adapter({
    async replayRange({ onTaskCompletion }) {
      onTaskCompletion({
        slot: 102, taskId: "4", transactionIndex: 4, transactionIdentity: "fork-shared-signature",
        outcome: "succeeded",
        trace: [{ traceIndex: 0, slot: 102 }]
      });
      onTaskCompletion({
        slot: 101, taskId: "4", transactionIndex: 4, transactionIdentity: "fork-shared-signature",
        outcome: "succeeded",
        trace: [{ traceIndex: 0, slot: 101 }]
      });
      return replayResult;
    }
  });
  const result = await runAgaveOfflineHistoricalReplay({ adapter: slotAdapter, request: slotRequest });
  assert.equal(result.ok, true);
  assert.deepEqual(result.records.map(record => [record.slot, record.taskId]), [[101, "4"], [102, "4"]]);
});


test("runner requires the exact target signature, ordinal, slot block ID and recent blockhash", async () => {
  for (const [field, value] of [
    ["signature", "2".repeat(88)],
    ["transactionIndex", 8],
    ["blockId", "J".repeat(44)],
    ["recentBlockhash", "K".repeat(44)]
  ]) {
    const result = await runAgaveOfflineHistoricalReplay({
      adapter: adapter({
        async replayRange({ onTaskCompletion }) {
          onTaskCompletion(completion("4"));
          onTaskCompletion(completion("5"));
          return {
            ...replayResult,
            canonicalLedger: {
              ...replayResult.canonicalLedger,
              targetTransaction: {
                ...replayResult.canonicalLedger.targetTransaction,
                [field]: value
              }
            }
          };
        }
      }),
      request
    });
    assert.equal(result.ok, false, field);
    assert.match(result.reason, /canonical ledger replay|exact target transaction/i);
  }
});

test("runner rejects RPC fallback, incomplete ancestors and writable ledger access", async () => {
  for (const change of [
    { readOnly: false },
    { rpcFallbackUsed: true },
    { allAncestorSlotsComplete: false },
    { interSlotChecksPassed: false },
    { targetSlotComplete: false }
  ]) {
    const result = await runAgaveOfflineHistoricalReplay({
      adapter: adapter({
        async replayRange({ onTaskCompletion }) {
          onTaskCompletion(completion("4"));
          onTaskCompletion(completion("5"));
          return { ...replayResult, canonicalLedger: { ...replayResult.canonicalLedger, ...change } };
        }
      }),
      request
    });
    assert.equal(result.ok, false);
  }
});

test("runner rejects a missing or malformed target transaction manifest before replay", async () => {
  let replayCalled = false;
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange() {
        replayCalled = true;
        return replayResult;
      }
    }),
    request: { ...request, targetSignature: "not-a-signature" }
  });
  assert.equal(result.ok, false);
  assert.equal(replayCalled, false);
});


test("public runner contains hostile top-level input getters", async () => {
  const hostile = Object.defineProperty({}, "adapter", {
    enumerable: true,
    get() { throw new Error("hostile top-level getter"); }
  });
  const result = await runAgaveOfflineHistoricalReplay(hostile);
  assert.equal(result.ok, false);
  assert.match(result.reason, /hostile object/i);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("public runner contains hostile adapter Proxy traps", async () => {
  const hostileAdapter = new Proxy({}, {
    get() { throw new Error("hostile adapter trap"); }
  });
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: hostileAdapter,
    request
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /hostile object/i);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("public runner contains hostile request Proxy traps", async () => {
  const hostileRequest = new Proxy({}, {
    get() { throw new Error("hostile request trap"); }
  });
  const result = await runAgaveOfflineHistoricalReplay({
    adapter: adapter(),
    request: hostileRequest
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /hostile object/i);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});


const expectedArtifactBinding = {
  genesisHash: request.genesisHash,
  slot: request.targetSlot,
  blockId: request.expectedTargetBlockId,
  signature: request.targetSignature,
  recentBlockhash: request.expectedRecentBlockhash,
  transactionIndex: request.expectedTransactionIndex,
  outerInstructionIndex: 0,
  transactionAccountKeys: [request.genesisHash],
  outerInstructionProgramId: request.genesisHash,
  outerInstructionDataBase64: "",
  outerInstructionAccountIndexes: [0]
};

test("assembles schema-v2 artifact from the exact slot-scoped target completion", async () => {
  const captureResult = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange({ onTaskCompletion }) {
        onTaskCompletion({
          slot: request.rootSlot + 1,
          taskId: "4", transactionIndex: 4,
          transactionIdentity: "4".repeat(88),
          outcome: "succeeded",
          trace: [{
            traceIndex: 0,
            callerTraceIndex: null,
            topLevelInstructionIndex: 0,
            stackHeight: 1,
            programId: request.genesisHash,
            instructionDataBase64: "",
            accounts: [{
              pubkey: request.genesisHash,
              transactionAccountIndex: 0,
              isSigner: true,
              isWritable: true
            }]
          }]
        });
        onTaskCompletion({
          slot: request.targetSlot,
          taskId: String(request.expectedTransactionIndex), transactionIndex: request.expectedTransactionIndex,
          transactionIdentity: request.targetSignature,
          outcome: "succeeded",
          trace: [{
            traceIndex: 0,
            callerTraceIndex: null,
            topLevelInstructionIndex: 0,
            stackHeight: 1,
            programId: request.genesisHash,
            instructionDataBase64: "",
            accounts: [{
              pubkey: request.genesisHash,
              transactionAccountIndex: 0,
              isSigner: true,
              isWritable: true
            }]
          }]
        });
        return replayResult;
      }
    }),
    request: {
      ...request,
      expectedTaskIds: [
        { slot: 101, taskId: "4", transactionIndex: 4 },
        { slot: 102, taskId: "7", transactionIndex: 7 }
      ]
    }
  });
  assert.equal(captureResult.ok, true, captureResult.reason);
  const assembled = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult,
    expected: expectedArtifactBinding
  });
  assert.equal(assembled.ok, true);
  assert.equal(assembled.status, "historical-replay-artifact-assembled-untrusted");
  assert.equal(assembled.artifact.schemaVersion, 2);
  assert.equal(assembled.artifact.capture.frames.length, 1);
  assert.equal(assembled.validation.status, "historical-replay-structure-valid-untrusted");
  assert.equal(assembled.producerAuthenticityVerified, false);
  assert.equal(assembled.historicalReplayVerified, false);
  assert.equal(assembled.signerPrivilegesVerified, false);
  assert.equal(assembled.execution, "not-authorized");

  const detachedExpected = {
    ...expectedArtifactBinding,
    signature: "2".repeat(88)
  };
  const detached = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult,
    expected: detachedExpected
  });
  assert.equal(detached.ok, false);
  assert.match(detached.reason, /target identity/i);
});

test("artifact assembly refuses a failed exact target even when other replay tasks completed", async () => {
  const captureResult = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange({ onTaskCompletion }) {
        onTaskCompletion({
          slot: request.rootSlot + 1,
          taskId: "4", transactionIndex: 4,
          transactionIdentity: "unrelated-failed",
          outcome: "failed",
          failureReason: "InstructionError",
          trace: []
        });
        onTaskCompletion({
          slot: request.targetSlot,
          taskId: String(request.expectedTransactionIndex), transactionIndex: request.expectedTransactionIndex,
          transactionIdentity: request.targetSignature,
          outcome: "failed",
          failureReason: "InstructionError",
          trace: []
        });
        return replayResult;
      }
    }),
    request: {
      ...request,
      expectedTaskIds: [
        { slot: request.rootSlot + 1, taskId: "4" },
        { slot: request.targetSlot, taskId: String(request.expectedTransactionIndex) }
      ]
    }
  });
  assert.equal(captureResult.ok, true, captureResult.reason);
  const assembled = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult,
    expected: expectedArtifactBinding
  });
  assert.equal(assembled.ok, false);
  assert.match(assembled.reason, /target transaction did not succeed/i);
  assert.equal(assembled.execution, "not-authorized");
});

test("artifact assembly rejects missing, duplicate, wrong-slot, and wrong-signature target completions", () => {
  const base = {
    ok: true,
    status: "offline-replay-capture-collected-untrusted",
    runtime: {
      commit: PINNED_AGAVE_OFFLINE_REPLAY_COMMIT,
      binarySha256: digest,
      featureSetDigest: digest
    },
    cluster: { genesisHash: request.genesisHash },
    replay: {
      manifestDigest: digest,
      snapshot: { rootSlot: 100, bankHash: digest, provenanceDigest: digest },
      ancestorStartSlot: 101,
      ancestorEndSlot: 102,
      targetBankHash: request.expectedTargetBankHash,
      targetTransaction: {
        slot: request.targetSlot,
        signature: request.targetSignature,
        transactionIndex: request.expectedTransactionIndex,
        blockId: request.expectedTargetBlockId,
        recentBlockhash: request.expectedRecentBlockhash
      }
    },
    programVersions,
    records: [{
      slot: request.targetSlot,
      taskId: String(request.expectedTransactionIndex), transactionIndex: request.expectedTransactionIndex,
      transactionIdentity: request.targetSignature,
      outcome: "succeeded",
      trace: [{
        traceIndex: 0,
        callerTraceIndex: null,
        topLevelInstructionIndex: 0,
        stackHeight: 1,
        programId: request.genesisHash,
        instructionDataBase64: "",
        accounts: [{
          pubkey: request.genesisHash,
          transactionAccountIndex: 0,
          isSigner: true,
          isWritable: true
        }]
      }]
    }]
  };
  const missing = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult: { ...base, records: [] },
    expected: expectedArtifactBinding
  });
  assert.equal(missing.ok, false);
  const duplicate = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult: { ...base, records: [...base.records, ...base.records] },
    expected: expectedArtifactBinding
  });
  assert.equal(duplicate.ok, false);
  const wrongSlot = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult: { ...base, records: [{ ...base.records[0], slot: request.targetSlot - 1 }] },
    expected: expectedArtifactBinding
  });
  assert.equal(wrongSlot.ok, false);
  const wrongSignature = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult: { ...base, records: [{ ...base.records[0], transactionIdentity: "2".repeat(88) }] },
    outcome: "succeeded",
    expected: expectedArtifactBinding
  });
  assert.equal(wrongSignature.ok, false);
});

test("artifact assembly refuses incomplete program-version evidence and malformed trace bindings", () => {
  const base = {
    ok: true,
    status: "offline-replay-capture-collected-untrusted",
    runtime: {
      commit: PINNED_AGAVE_OFFLINE_REPLAY_COMMIT,
      binarySha256: digest,
      featureSetDigest: digest
    },
    cluster: { genesisHash: request.genesisHash },
    replay: {
      manifestDigest: digest,
      snapshot: { rootSlot: 100, bankHash: digest, provenanceDigest: digest },
      ancestorStartSlot: 101,
      ancestorEndSlot: 102,
      targetBankHash: request.expectedTargetBankHash,
      targetTransaction: {
        slot: request.targetSlot,
        signature: request.targetSignature,
        transactionIndex: request.expectedTransactionIndex,
        blockId: request.expectedTargetBlockId,
        recentBlockhash: request.expectedRecentBlockhash
      }
    },
    programVersions,
    records: [{
      slot: request.targetSlot,
      taskId: String(request.expectedTransactionIndex), transactionIndex: request.expectedTransactionIndex,
      transactionIdentity: request.targetSignature,
      outcome: "succeeded",
      trace: [{
        traceIndex: 0,
        callerTraceIndex: null,
        topLevelInstructionIndex: 0,
        stackHeight: 1,
        programId: request.genesisHash,
        instructionDataBase64: "",
        accounts: [{
          pubkey: request.genesisHash,
          transactionAccountIndex: 0,
          isSigner: true,
          isWritable: true
        }]
      }]
    }]
  };
  assert.equal(buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult: base,
    expected: expectedArtifactBinding,
    programVersions: []
  }).ok, false);
  assert.equal(buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult: base,
    expected: { ...expectedArtifactBinding, outerInstructionIndex: -1 }
  }).ok, false);
});


test("artifact assembly retains a successful target when an unrelated ancestor transaction failed", async () => {
  const captureResult = await runAgaveOfflineHistoricalReplay({
    adapter: adapter({
      async replayRange({ onTaskCompletion }) {
        onTaskCompletion({
          slot: request.rootSlot + 1,
          taskId: "4",
          transactionIndex: 4,
          transactionIdentity: "unrelated-failed",
          outcome: "failed",
          failureReason: "InstructionError",
          trace: []
        });
        onTaskCompletion({
          slot: request.targetSlot,
          taskId: String(request.expectedTransactionIndex),
          transactionIndex: request.expectedTransactionIndex,
          transactionIdentity: request.targetSignature,
          outcome: "succeeded",
          trace: [{
            traceIndex: 0,
            callerTraceIndex: null,
            topLevelInstructionIndex: 0,
            stackHeight: 1,
            programId: request.genesisHash,
            instructionDataBase64: "",
            accounts: [{
              pubkey: request.genesisHash,
              transactionAccountIndex: 0,
              isSigner: true,
              isWritable: true
            }]
          }]
        });
        return replayResult;
      }
    }),
    request: {
      ...request,
      expectedTaskIds: [
        { slot: request.rootSlot + 1, taskId: "4" },
        { slot: request.targetSlot, taskId: String(request.expectedTransactionIndex) }
      ]
    }
  });

  assert.equal(captureResult.ok, true, captureResult.reason);
  assert.equal(captureResult.records[0].outcome, "failed");
  assert.equal(captureResult.records[1].outcome, "succeeded");

  const assembled = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult,
    expected: expectedArtifactBinding
  });
  assert.equal(assembled.ok, true, assembled.reason);
  assert.equal(assembled.status, "historical-replay-artifact-assembled-untrusted");
  assert.equal(assembled.artifact.transaction.signature, request.targetSignature);
  assert.equal(assembled.artifact.capture.frames.length, 1);
  assert.equal(assembled.producerAuthenticityVerified, false);
  assert.equal(assembled.historicalReplayVerified, false);
  assert.equal(assembled.execution, "not-authorized");
});
