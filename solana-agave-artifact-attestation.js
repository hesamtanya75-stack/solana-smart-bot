import { createHash } from "node:crypto";
import {
  canonicalizeAgaveReplayPayload,
  verifyAgaveReplayAttestation
} from "./solana-agave-replay-attestation.js";
import { validateAgaveHistoricalReplayArtifact } from "./solana-agave-historical-replay-evidence.js";
import { verifyAgaveProducerRegistry } from "./solana-agave-trust-registry.js";
import { validateAgaveReproducibleBuildEvidence } from "./solana-agave-reproducible-build-evidence.js";

const MAX_CANONICAL_ARTIFACT_BYTES = 4 * 1024 * 1024;

function fail(reason, details = {}) {
  return Object.freeze({
    ok: false,
    status: "producer-artifact-attestation-unverified",
    reason,
    ...details,
    artifactStructureVerified: details.artifactStructureVerified === true,
    registrySignatureVerified: details.registrySignatureVerified === true,
    producerSignatureVerified: false,
    producerAuthenticityVerified: false,
    rebuildDigestsMatch: false,
    artifactBinaryBound: false,
    buildProvenanceVerified: false,
    historicalReplayVerified: false,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    routeCpiVerified: false,
    deployedProgramReconciliationVerified: false,
    execution: "not-authorized"
  });
}

function detachedJson(value, label) {
  const bytes = Buffer.from(canonicalizeAgaveReplayPayload(value), "utf8");
  if (bytes.byteLength > MAX_CANONICAL_ARTIFACT_BYTES) {
    throw new RangeError(label + " exceeds the canonical byte limit");
  }
  return { bytes, value: JSON.parse(bytes.toString("utf8")) };
}

/**
 * Validate the complete replay artifact and verify a producer signature over
 * its canonical digest, bound to the signed registry version/digest and key ID.
 *
 * This is deliberately an evidence-integrity result only. The root key,
 * rollback floor, and time are supplied by the caller, so this function cannot
 * establish an independently governed trust anchor or authorize execution.
 */
function verifyAgaveReplayArtifactAttestationInternal({
  artifact,
  expectedTransaction,
  producerAttestation,
  registryManifest,
  registryAttestation,
  rootPublicKey,
  minimumRegistryVersion,
  nowUnixSeconds,
  reproducibleBuildEvidence
} = {}) {
  let detachedArtifact;
  let detachedExpected;
  let detachedProducerAttestation;
  try {
    detachedArtifact = detachedJson(artifact, "Replay artifact");
    detachedExpected = detachedJson(expectedTransaction, "Expected transaction binding");
    detachedProducerAttestation = detachedJson(producerAttestation, "Producer attestation");
  } catch {
    return fail("Artifact, expected binding, or producer attestation is not bounded canonical JSON");
  }

  const artifactDigest = createHash("sha256").update(detachedArtifact.bytes).digest("hex");
  const structure = validateAgaveHistoricalReplayArtifact({
    artifact: detachedArtifact.value,
    expected: detachedExpected.value
  });
  if (!structure.ok) return fail("Replay artifact structure or transaction binding failed: " + structure.reason);

  let buildEvidence = Object.freeze({
    ok: false,
    status: "not-supplied",
    rebuildsByteIdentical: false,
    artifactBinaryBound: false,
    buildProvenanceVerified: false
  });
  if (reproducibleBuildEvidence !== undefined) {
    buildEvidence = validateAgaveReproducibleBuildEvidence({
      evidence: reproducibleBuildEvidence,
      artifactBinarySha256: detachedArtifact.value.runtime.binarySha256
    });
    if (!buildEvidence.ok) {
      return fail("Reproducible build evidence did not bind to the replay artifact: " + buildEvidence.reason, {
        artifactDigest,
        artifactStructureVerified: true,
        rebuildDigestsMatch: false,
        artifactBinaryBound: false
      });
    }
  }

  const keyId = detachedProducerAttestation.value?.keyId;
  const registry = verifyAgaveProducerRegistry({
    manifest: registryManifest,
    attestation: registryAttestation,
    rootPublicKey,
    expected: {
      minimumRegistryVersion,
      nowUnixSeconds,
      keyId,
      role: "historical-replay-producer",
      clusterGenesisHash: detachedArtifact.value.cluster.genesisHash,
      artifactSchemaVersion: detachedArtifact.value.schemaVersion,
      agaveCommit: detachedArtifact.value.runtime.commit,
      binarySha256: detachedArtifact.value.runtime.binarySha256
    }
  });
  if (!registry.ok) {
    return fail("Producer trust registry policy failed: " + registry.reason, {
      artifactDigest,
      artifactStructureVerified: true
    });
  }

  const signedPayload = {
    schemaVersion: 1,
    evidenceType: "solana-agave-historical-replay-artifact",
    artifactDigest,
    registryVersion: registry.registryVersion,
    registryDigest: registry.registryDigest,
    producerKeyId: registry.keyId
  };
  const producer = verifyAgaveReplayAttestation({
    payload: signedPayload,
    attestation: detachedProducerAttestation.value,
    trustedKeys: new Map([[registry.keyId,
      registryManifest.entries.find(entry => entry.keyId === registry.keyId).publicKeyPem
    ]])
  });
  if (!producer.ok) {
    return fail("Producer signature did not bind the validated artifact and registry: " + producer.reason, {
      artifactDigest,
      registryDigest: registry.registryDigest,
      registryVersion: registry.registryVersion,
      registrySignatureVerified: true,
      artifactStructureVerified: true
    });
  }

  return Object.freeze({
    ok: true,
    status: "artifact-and-registry-signatures-valid-untrusted",
    artifactDigest,
    registryDigest: registry.registryDigest,
    registryVersion: registry.registryVersion,
    producerKeyId: registry.keyId,
    artifactStructureVerified: true,
    registrySignatureVerified: true,
    producerSignatureVerified: true,
    producerAuthenticityVerified: false,
    rebuildDigestsMatch: buildEvidence.rebuildsByteIdentical === true,
    artifactBinaryBound: buildEvidence.artifactBinaryBound === true,
    buildProvenanceVerified: false,
    historicalReplayVerified: false,
    signerPrivilegesVerified: false,
    writablePrivilegesVerified: false,
    routeCpiVerified: false,
    deployedProgramReconciliationVerified: false,
    execution: "not-authorized"
  });
}

/**
 * Keep hostile top-level input objects from escaping the public artifact verifier.
 * Destructuring is intentionally performed inside this catch boundary because
 * Proxy get traps can throw before the internal verifier begins validation.
 */
export function verifyAgaveReplayArtifactAttestation(input = {}) {
  try {
    return verifyAgaveReplayArtifactAttestationInternal(input);
  } catch {
    return fail("Artifact attestation inspection failed on an unsupported or hostile object");
  }
}
