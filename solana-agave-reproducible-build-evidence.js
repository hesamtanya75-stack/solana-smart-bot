const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;

function fail(reason) {
  return Object.freeze({
    ok: false,
    status: "reproducible-build-evidence-unverified",
    reason,
    evidenceStructureVerified: false,
    rebuildsByteIdentical: false,
    artifactBinaryBound: false,
    buildProvenanceVerified: false,
    producerAuthenticityVerified: false,
    execution: "not-authorized"
  });
}

function exactObject(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && own.every(key => {
    if (typeof key !== "string" || !keys.includes(key)) return false;
    const d = Object.getOwnPropertyDescriptor(value, key);
    return Boolean(d && d.enumerable && Object.prototype.hasOwnProperty.call(d, "value"));
  }) && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function boundedText(value, max = 512) {
  return typeof value === "string" && value.length > 0 &&
    value.length <= max && value.trim() === value;
}

/**
 * Check the structural consistency of two independent build records.
 * This does NOT authenticate builders or provenance signatures.
 */
function validateAgaveReproducibleBuildEvidenceInternal({ evidence, artifactBinarySha256 } = {}) {
  const topKeys = ["schemaVersion", "source", "builders"];
  if (!exactObject(evidence, topKeys) || evidence.schemaVersion !== 1 ||
      !exactObject(evidence.source, [
        "repository", "sourceCommit", "agaveCommit", "patchSetSha256",
        "lockfileSha256", "dependencyMaterialsSha256", "toolchainSha256",
        "target", "buildParametersSha256"
      ]) || !Array.isArray(evidence.builders) || evidence.builders.length !== 2) {
    return fail("Build evidence schema or builder count is invalid");
  }

  const s = evidence.source;
  if (!boundedText(s.repository) || !COMMIT.test(s.sourceCommit || "") ||
      !COMMIT.test(s.agaveCommit || "") ||
      ![s.patchSetSha256, s.lockfileSha256, s.dependencyMaterialsSha256,
        s.toolchainSha256, s.buildParametersSha256].every(value => SHA256.test(value || "")) ||
      !boundedText(s.target, 128)) {
    return fail("Build source, patch, dependency, toolchain, or parameter binding is malformed");
  }

  const builders = [];
  for (const build of evidence.builders) {
    if (!exactObject(build, [
      "builderId", "workflowRevision", "sourceCommit",
      "materialsSha256", "binarySha256", "outputBytes"
    ]) || !boundedText(build.builderId, 256) ||
        !COMMIT.test(build.workflowRevision || "") ||
        !COMMIT.test(build.sourceCommit || "") ||
        !SHA256.test(build.materialsSha256 || "") ||
        !SHA256.test(build.binarySha256 || "") ||
        !Number.isSafeInteger(build.outputBytes) || build.outputBytes < 1) {
      return fail("A build record is malformed or unbounded");
    }
    builders.push(build);
  }

  if (builders[0].builderId === builders[1].builderId) {
    return fail("Rebuilds do not identify independent builders");
  }
  if (builders.some(build => build.sourceCommit !== s.sourceCommit)) {
    return fail("Build source commit does not match the declared source");
  }
  if (builders[0].materialsSha256 !== builders[1].materialsSha256) {
    return fail("Independent builds used different resolved materials");
  }
  if (builders[0].binarySha256 !== builders[1].binarySha256 ||
      builders[0].outputBytes !== builders[1].outputBytes) {
    return fail("Independent build outputs are not byte-identical");
  }
  if (!SHA256.test(artifactBinarySha256 || "") ||
      builders[0].binarySha256 !== artifactBinarySha256) {
    return fail("Reproduced binary digest does not match the replay artifact runtime digest");
  }

  return Object.freeze({
    ok: true,
    status: "rebuild-digests-match-untrusted",
    sourceCommit: s.sourceCommit,
    agaveCommit: s.agaveCommit,
    binarySha256: builders[0].binarySha256,
    outputBytes: builders[0].outputBytes,
    evidenceStructureVerified: true,
    rebuildsByteIdentical: true,
    artifactBinaryBound: true,
    // Builder identity and provenance signatures still require an independent trust provider.
    buildProvenanceVerified: false,
    producerAuthenticityVerified: false,
    execution: "not-authorized"
  });
}

/**
 * Treat hostile Proxy traps and reflective inspection failures as invalid evidence.
 * No untrusted object inspection error may escape the fail-closed verifier.
 */
export function validateAgaveReproducibleBuildEvidence(input = {}) {
  try {
    return validateAgaveReproducibleBuildEvidenceInternal(input);
  } catch {
    return fail("Build evidence inspection failed on an unsupported or hostile object");
  }
}
