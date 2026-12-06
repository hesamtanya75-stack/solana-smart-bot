import test from "node:test";
import assert from "node:assert/strict";
import { validateAgaveReproducibleBuildEvidence } from "../solana-agave-reproducible-build-evidence.js";

const hash = "a".repeat(64);
const commit = "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87";

function makeEvidence(overrides = {}) {
  const source = {
    repository: "https://github.com/anza-xyz/agave",
    sourceCommit: commit,
    agaveCommit: commit,
    patchSetSha256: hash,
    lockfileSha256: hash,
    dependencyMaterialsSha256: hash,
    toolchainSha256: hash,
    target: "x86_64-unknown-linux-gnu",
    buildParametersSha256: hash
  };
  const base = {
    schemaVersion: 1,
    source,
    builders: [
      { builderId: "builder-a://independent", workflowRevision: commit,
        sourceCommit: commit, materialsSha256: hash, binarySha256: hash, outputBytes: 4096 },
      { builderId: "builder-b://independent", workflowRevision: "2e809a7adad6b413f70c3e2171ab7a89b4fa9e87",
        sourceCommit: commit, materialsSha256: hash, binarySha256: hash, outputBytes: 4096 }
    ]
  };
  return { ...base, ...overrides };
}

test("two independent matching builds bind the replay artifact digest but remain unauthenticated", () => {
  const result = validateAgaveReproducibleBuildEvidence({
    evidence: makeEvidence(), artifactBinarySha256: hash
  });
  assert.equal(result.ok, true);
  assert.equal(result.rebuildsByteIdentical, true);
  assert.equal(result.artifactBinaryBound, true);
  assert.equal(result.buildProvenanceVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});

test("one builder cannot satisfy independent rebuild requirement", () => {
  const evidence = makeEvidence();
  evidence.builders[1].builderId = evidence.builders[0].builderId;
  const result = validateAgaveReproducibleBuildEvidence({ evidence, artifactBinarySha256: hash });
  assert.equal(result.ok, false);
  assert.match(result.reason, /independent builders/);
});

test("different binary digests or sizes fail reproducibility", () => {
  for (const patch of [{ binarySha256: "b".repeat(64) }, { outputBytes: 4097 }]) {
    const evidence = makeEvidence();
    evidence.builders[1] = { ...evidence.builders[1], ...patch };
    const result = validateAgaveReproducibleBuildEvidence({ evidence, artifactBinarySha256: hash });
    assert.equal(result.ok, false);
    assert.match(result.reason, /not byte-identical/);
  }
});

test("different material manifests fail reproducibility", () => {
  const evidence = makeEvidence();
  evidence.builders[1].materialsSha256 = "b".repeat(64);
  const result = validateAgaveReproducibleBuildEvidence({ evidence, artifactBinarySha256: hash });
  assert.equal(result.ok, false);
  assert.match(result.reason, /different resolved materials/);
});

test("source substitution and artifact digest mismatch fail closed", () => {
  const evidence = makeEvidence();
  evidence.builders[0].sourceCommit = "3e809a7adad6b413f70c3e2171ab7a89b4fa9e87";
  assert.match(
    validateAgaveReproducibleBuildEvidence({ evidence, artifactBinarySha256: hash }).reason,
    /source commit/
  );
  assert.match(
    validateAgaveReproducibleBuildEvidence({ evidence: makeEvidence(), artifactBinarySha256: "b".repeat(64) }).reason,
    /does not match/
  );
});

test("malformed and accessor-backed evidence fails without invoking getters", () => {
  let invoked = false;
  const evidence = makeEvidence();
  Object.defineProperty(evidence.source, "repository", {
    enumerable: true, configurable: true,
    get() { invoked = true; return "attacker-controlled"; }
  });
  const result = validateAgaveReproducibleBuildEvidence({ evidence, artifactBinarySha256: hash });
  assert.equal(result.ok, false);
  assert.equal(invoked, false);
});

test("missing builder, malformed digest, and oversized identities fail closed", () => {
  assert.equal(validateAgaveReproducibleBuildEvidence({
    evidence: { ...makeEvidence(), builders: [makeEvidence().builders[0]] },
    artifactBinarySha256: hash
  }).ok, false);
  const evidence = makeEvidence();
  evidence.builders[0].builderId = "x".repeat(257);
  assert.equal(validateAgaveReproducibleBuildEvidence({ evidence, artifactBinarySha256: hash }).ok, false);
});

test("hostile Proxy reflection traps fail closed without escaping the validator", () => {
  const evidence = new Proxy({}, {
    getPrototypeOf() { throw new Error("hostile getPrototypeOf trap"); },
    ownKeys() { throw new Error("hostile ownKeys trap"); }
  });
  const result = validateAgaveReproducibleBuildEvidence({
    evidence,
    artifactBinarySha256: hash
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /inspection failed/);
  assert.equal(result.buildProvenanceVerified, false);
  assert.equal(result.producerAuthenticityVerified, false);
  assert.equal(result.execution, "not-authorized");
});
