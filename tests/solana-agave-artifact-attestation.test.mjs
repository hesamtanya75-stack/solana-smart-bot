import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { verifyAgaveReplayArtifactAttestation, verifyAgaveReplayArtifactAttestationWithRfc3161 } from "../solana-agave-artifact-attestation.js";
import { buildAgaveHistoricalReplayArtifactFromCapture } from "../solana-agave-offline-replay-runner.js";
import { PINNED_AGAVE_OFFLINE_REPLAY_COMMIT } from "../solana-agave-offline-replay-runner.js";
import { canonicalizeAgaveReplayPayload } from "../solana-agave-replay-attestation.js";
import { PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT } from "../solana-agave-historical-replay-evidence.js";

const root = generateKeyPairSync("ed25519");
const producer = generateKeyPairSync("ed25519");
const rootPublicPem = root.publicKey.export({ type: "spki", format: "pem" });
const producerPublicPem = producer.publicKey.export({ type: "spki", format: "pem" });
const now = 1_800_000_000;
const genesis = "11111111111111111111111111111111";
const blockId = "SysvarRent111111111111111111111111111111111";
const blockhash = "SysvarC1ock11111111111111111111111111111111";
const program = "11111111111111111111111111111111";
const account = "SysvarRent111111111111111111111111111111111";
const digest = "a".repeat(64);
const signature = "1".repeat(88);

function makeArtifact() {
  return {
    schemaVersion: 2,
    evidenceClass: "agave-historical-replay-trace-untrusted",
    cluster: { genesisHash: genesis },
    slot: { number: 42, blockId },
    transaction: {
      signature,
      recentBlockhash: blockhash,
      slot: 42,
      transactionIndex: 3
    },
    runtime: {
      name: "agave",
      commit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      binarySha256: digest,
      featureSetDigest: digest
    },
    replay: {
      complete: true,
      manifestDigest: digest,
      ancestorStartSlot: 11,
      ancestorEndSlot: 42,
      snapshot: {
        rootSlot: 10,
        bankHash: digest,
        provenanceDigest: digest
      },
      targetBankHash: digest
    },
    programVersions: [{
      programId: program,
      deploymentSlot: 1,
      executableSha256: digest,
      programDataSha256: null
    }],
    capture: {
      complete: true,
      frames: [{
        traceIndex: 0,
        topLevelInstructionIndex: 0,
        stackHeight: 1,
        callerTraceIndex: null,
        programId: program,
        instructionDataBase64: "",
        accounts: [{
          pubkey: account,
          transactionAccountIndex: 0,
          isSigner: false,
          isWritable: false
        }]
      }]
    }
  };
}

const expectedTransaction = {
  genesisHash: genesis,
  slot: 42,
  blockId,
  signature,
  recentBlockhash: blockhash,
  transactionIndex: 3,
  outerInstructionIndex: 0,
  transactionAccountKeys: [account],
  outerInstructionProgramId: program,
  outerInstructionDataBase64: "",
  outerInstructionAccountIndexes: [0]
};

function makeRegistry() {
  return {
    schemaVersion: 1,
    registryVersion: 7,
    issuedAt: now - 100,
    expiresAt: now + 100,
    entries: [{
      keyId: "replay-prod-01",
      publicKeyPem: producerPublicPem,
      role: "historical-replay-producer",
      clusterGenesisHash: genesis,
      artifactSchemaVersion: 2,
      agaveCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      binarySha256: digest,
      notBefore: now - 50,
      notAfter: now + 50,
      revoked: false
    }]
  };
}

function makeRootAttestation(manifest, privateKey = root.privateKey) {
  const bytes = Buffer.from(canonicalizeAgaveReplayPayload(manifest));
  return {
    schemaVersion: 1,
    algorithm: "Ed25519",
    payloadSha256: createHash("sha256").update(bytes).digest("hex"),
    signatureBase64: sign(null, bytes, privateKey).toString("base64")
  };
}

function makeProducerAttestation(artifact, manifest, privateKey = producer.privateKey) {
  const artifactDigest = createHash("sha256")
    .update(canonicalizeAgaveReplayPayload(artifact))
    .digest("hex");
  const registryDigest = createHash("sha256")
    .update(canonicalizeAgaveReplayPayload(manifest))
    .digest("hex");
  const payload = {
    schemaVersion: 1,
    evidenceType: "solana-agave-historical-replay-artifact",
    artifactDigest,
    registryVersion: manifest.registryVersion,
    registryDigest,
    producerKeyId: "replay-prod-01"
  };
  const bytes = Buffer.from(canonicalizeAgaveReplayPayload(payload));
  return {
    schemaVersion: 1,
    algorithm: "Ed25519",
    keyId: "replay-prod-01",
    payloadSha256: createHash("sha256").update(bytes).digest("hex"),
    signatureBase64: sign(null, bytes, privateKey).toString("base64")
  };
}

function verify(overrides = {}) {
  const artifact = overrides.artifact || makeArtifact();
  const manifest = overrides.registryManifest || makeRegistry();
  return verifyAgaveReplayArtifactAttestation({
    artifact,
    expectedTransaction: overrides.expectedTransaction || expectedTransaction,
    producerAttestation: overrides.producerAttestation ||
      makeProducerAttestation(artifact, manifest),
    registryManifest: manifest,
    registryAttestation: overrides.registryAttestation || makeRootAttestation(manifest),
    rootPublicKey: overrides.rootPublicKey || rootPublicPem,
    minimumRegistryVersion: overrides.minimumRegistryVersion ?? 7,
    nowUnixSeconds: overrides.nowUnixSeconds ?? now,
    reproducibleBuildEvidence: overrides.reproducibleBuildEvidence
  });
}

test("valid artifact and signed registry produce integrity-only, non-authorizing evidence", () => {
  const result = verify();
  assert.equal(result.ok, true);
  assert.equal(result.artifactStructureVerified, true);
  assert.equal(result.registrySignatureVerified, true);
  assert.equal(result.producerSignatureVerified, true);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("artifact mutation after signing fails producer digest verification", () => {
  const artifact = makeArtifact();
  const producerAttestation = makeProducerAttestation(artifact, makeRegistry());
  const mutated = { ...artifact, replay: { ...artifact.replay, targetBankHash: "b".repeat(64) } };
  const result = verify({ artifact: mutated, producerAttestation });
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature|digest/i);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("transaction identity mismatch fails before signature acceptance", () => {
  const result = verify({
    expectedTransaction: { ...expectedTransaction, slot: 43 }
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /structure or transaction binding/);
});

test("producer signature cannot be replayed under another registry version", () => {
  const artifact = makeArtifact();
  const manifest = makeRegistry();
  const producerAttestation = makeProducerAttestation(artifact, manifest);
  const rotated = { ...manifest, registryVersion: 8 };
  const result = verify({
    registryManifest: rotated,
    registryAttestation: makeRootAttestation(rotated),
    producerAttestation
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /signature|digest/i);
});

test("caller-selected root key still cannot establish producer authenticity", () => {
  const attacker = generateKeyPairSync("ed25519");
  const manifest = makeRegistry();
  const result = verify({
    registryManifest: manifest,
    registryAttestation: makeRootAttestation(manifest, attacker.privateKey),
    rootPublicKey: attacker.publicKey.export({ type: "spki", format: "pem" })
  });
  assert.equal(result.ok, true);
  assert.equal(result.registrySignatureVerified, true);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("malformed and accessor-backed artifact inputs fail closed without invoking getters", () => {
  let invoked = false;
  const artifact = makeArtifact();
  const producerAttestation = makeProducerAttestation(artifact, makeRegistry());
  Object.defineProperty(artifact, "extra", {
    enumerable: true,
    get() {
      invoked = true;
      return true;
    }
  });
  const result = verify({ artifact, producerAttestation });
  assert.equal(result.ok, false);
  assert.equal(invoked, false);
});

test("independent rebuild evidence is bound to the replay artifact runtime binary digest", () => {
  const artifact = makeArtifact();
  const manifest = makeRegistry();
  const reproducibleBuildEvidence = {
    schemaVersion: 1,
    source: {
      repository: "https://github.com/anza-xyz/agave",
      sourceCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      agaveCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      patchSetSha256: digest,
      lockfileSha256: digest,
      dependencyMaterialsSha256: digest,
      toolchainSha256: digest,
      target: "x86_64-unknown-linux-gnu",
      buildParametersSha256: digest
    },
    builders: [
      { builderId: "builder-a", workflowRevision: "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87",
        sourceCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT, materialsSha256: digest,
        binarySha256: digest, outputBytes: 4096 },
      { builderId: "builder-b", workflowRevision: "2e809a7adad6b413f70c3e2171ab7a89b4fa9e87",
        sourceCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT, materialsSha256: digest,
        binarySha256: digest, outputBytes: 4096 }
    ]
  };
  const result = verify({ artifact, registryManifest: manifest, reproducibleBuildEvidence });
  assert.equal(result.ok, true);
  assert.equal(result.rebuildDigestsMatch, true);
  assert.equal(result.artifactBinaryBound, true);
  assert.equal(result.buildProvenanceVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("mismatched independent rebuild evidence fails artifact attestation closed", () => {
  const artifact = makeArtifact();
  const reproducibleBuildEvidence = {
    schemaVersion: 1,
    source: {
      repository: "https://github.com/anza-xyz/agave",
      sourceCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      agaveCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      patchSetSha256: digest,
      lockfileSha256: digest,
      dependencyMaterialsSha256: digest,
      toolchainSha256: digest,
      target: "x86_64-unknown-linux-gnu",
      buildParametersSha256: digest
    },
    builders: [
      { builderId: "builder-a", workflowRevision: "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87",
        sourceCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT, materialsSha256: digest,
        binarySha256: digest, outputBytes: 4096 },
      { builderId: "builder-b", workflowRevision: "2e809a7adad6b413f70c3e2171ab7a89b4fa9e87",
        sourceCommit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT, materialsSha256: digest,
        binarySha256: "b".repeat(64), outputBytes: 4096 }
    ]
  };
  const result = verify({ artifact, reproducibleBuildEvidence });
  assert.equal(result.ok, false);
  assert.match(result.reason, /Reproducible build evidence did not bind/);
  assert.equal(result.artifactBinaryBound, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("hostile top-level Proxy input fails closed without escaping artifact attestation verification", () => {
  const hostile = new Proxy({}, {
    get() {
      throw new Error("top-level property trap");
    }
  });
  const result = verifyAgaveReplayArtifactAttestation(hostile);
  assert.equal(result.ok, false);
  assert.match(result.reason, /inspection failed/i);
  assert.equal(result.artifactStructureVerified, false);
  assert.equal(result.registrySignatureVerified, false);
  assert.equal(result.producerSignatureVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.buildProvenanceVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.execution, "not-authorized");
});


test("caller-controlled root, registry floor, and clock never promote forged producer evidence", () => {
  const attackerRoot = generateKeyPairSync("ed25519");
  const attackerProducer = generateKeyPairSync("ed25519");
  const artifact = makeArtifact();
  const manifest = makeRegistry();
  manifest.registryVersion = 1;
  manifest.entries[0].publicKeyPem =
    attackerProducer.publicKey.export({ type: "spki", format: "pem" });

  const registryAttestation = makeRootAttestation(manifest, attackerRoot.privateKey);
  const artifactDigest = createHash("sha256")
    .update(canonicalizeAgaveReplayPayload(artifact))
    .digest("hex");
  const registryDigest = createHash("sha256")
    .update(canonicalizeAgaveReplayPayload(manifest))
    .digest("hex");
  const signedPayload = {
    schemaVersion: 1,
    evidenceType: "solana-agave-historical-replay-artifact",
    artifactDigest,
    registryVersion: manifest.registryVersion,
    registryDigest,
    producerKeyId: "replay-prod-01"
  };
  const payloadBytes = Buffer.from(canonicalizeAgaveReplayPayload(signedPayload));
  const producerAttestation = {
    schemaVersion: 1,
    algorithm: "Ed25519",
    keyId: "replay-prod-01",
    payloadSha256: createHash("sha256").update(payloadBytes).digest("hex"),
    signatureBase64: sign(null, payloadBytes, attackerProducer.privateKey).toString("base64")
  };

  const result = verify({
    artifact,
    registryManifest: manifest,
    registryAttestation,
    producerAttestation,
    rootPublicKey: attackerRoot.publicKey.export({ type: "spki", format: "pem" }),
    minimumRegistryVersion: 1,
    nowUnixSeconds: now
  });

  assert.equal(result.ok, true);
  assert.equal(result.registrySignatureVerified, true);
  assert.equal(result.producerSignatureVerified, true);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.buildProvenanceVerified, false);
  assert.equal(result.historicalReplayVerified, false);
  assert.equal(result.signerPrivilegesVerified, false);
  assert.equal(result.writablePrivilegesVerified, false);
  assert.equal(result.routeCpiVerified, false);
  assert.equal(result.deployedProgramReconciliationVerified, false);
  assert.equal(result.execution, "not-authorized");
});


test("offline runtime capture assembles directly into the signed schema-v2 artifact verification path", () => {
  const artifact = makeArtifact();
  const captureResult = {
    ok: true,
    status: "offline-replay-capture-collected-untrusted",
    runtime: {
      commit: PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT,
      binarySha256: digest,
      featureSetDigest: digest
    },
    cluster: { genesisHash: genesis },
    replay: {
      manifestDigest: digest,
      snapshot: {
        rootSlot: 10,
        bankHash: digest,
        provenanceDigest: digest
      },
      ancestorStartSlot: 11,
      ancestorEndSlot: 42,
      targetBankHash: digest,
      targetTransaction: {
        slot: 42,
        signature,
        transactionIndex: 3,
        blockId,
        recentBlockhash: blockhash
      }
    },
    programVersions: artifact.programVersions,
    records: [{
      slot: 42,
      taskId: "3",
      transactionIndex: 3,
      transactionIdentity: signature,
      outcome: "succeeded",
      trace: artifact.capture.frames
    }]
  };
  const assembled = buildAgaveHistoricalReplayArtifactFromCapture({
    captureResult,
    expected: expectedTransaction
  });
  assert.equal(assembled.ok, true, assembled.reason);
  assert.deepEqual(assembled.artifact, artifact);

  const verified = verify({ artifact: assembled.artifact });
  assert.equal(verified.ok, true, verified.reason);
  assert.equal(verified.artifactStructureVerified, true);
  assert.equal(verified.registrySignatureVerified, true);
  assert.equal(verified.producerSignatureVerified, true);
  assert.equal(verified.producerAuthenticityVerified, false);
  assert.equal(verified.historicalReplayVerified, false);
  assert.equal(verified.signerPrivilegesVerified, false);
  assert.equal(verified.writablePrivilegesVerified, false);
  assert.equal(verified.execution, "not-authorized");
  assert.equal(PINNED_AGAVE_OFFLINE_REPLAY_COMMIT, PINNED_AGAVE_HISTORICAL_REPLAY_COMMIT);
});


test("RFC3161 artifact entry point rejects caller time and fails closed without valid timestamp evidence", () => {
  const artifact = makeArtifact();
  const manifest = makeRegistry();
  const producerAttestation = makeProducerAttestation(artifact, manifest);
  const common = {
    artifact,
    expectedTransaction,
    producerAttestation,
    registryManifest: manifest,
    registryAttestation: makeRootAttestation(manifest),
    rootPublicKey: rootPublicPem,
    minimumRegistryVersion: 7,
    timestampToken: Buffer.from([0x30, 0x00]),
    timestampNonce: "1",
    tsaTrustAnchors: [rootPublicPem]
  };
  const callerTime = verifyAgaveReplayArtifactAttestationWithRfc3161({
    ...common,
    nowUnixSeconds: now
  });
  assert.equal(callerTime.ok, false);
  assert.match(callerTime.reason, /does not accept caller-supplied time/i);
  assert.equal(callerTime.execution, "not-authorized");

  const noTimestamp = verifyAgaveReplayArtifactAttestationWithRfc3161(common);
  assert.equal(noTimestamp.ok, false);
  assert.equal(noTimestamp.trustedTimeVerified, false);
  assert.equal(noTimestamp.producerAuthenticityVerified, false);
  assert.equal(noTimestamp.execution, "not-authorized");
});
