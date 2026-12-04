import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVED_CPI_PROGRAM_REGISTRY,
  evaluateCpiProgramRegistryEvidence,
  evaluateCpiProgramRegistrySet
} from "../cpi-program-registry.mjs";

const keyA = "11111111111111111111111111111111";
const keyB = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const upgradeableLoader = "BPFLoaderUpgradeab1e11111111111111111111111";
const legacyLoaderV1 = "BPFLoader1111111111111111111111111111111111";
const legacyLoaderV2 = "BPFLoader2111111111111111111111111111111111";
const validEvidence = () => ({
  programId: "So11111111111111111111111111111111111111112",
  loaderOwner: upgradeableLoader,
  programDataAddress: keyA,
  deploymentSlot: 123,
  observedAtSlot: 456,
  upgradeAuthority: null,
  upgradeAuthorityPolicy: "immutable-only",
  deployedBinarySha256: "a".repeat(64),
  decoderVersion: "jupiter-v6-reviewed-decoder-1",
  evidenceVersion: "registry-evidence-v1",
  supportedSwapVariants: ["Raydium"],
  finalizedEvidence: true,
  binaryIdentityReviewed: true,
  variantMappingReviewed: true,
  poolOwnershipReviewed: true,
  accountPrivilegesReviewed: true,
  reviewReference: "security-review-2026-11-29"
});

test("production CPI registry is empty and cannot approve entries", () => {
  assert.deepEqual(APPROVED_CPI_PROGRAM_REGISTRY, []);
  const result = evaluateCpiProgramRegistryEvidence(validEvidence());
  assert.equal(result.evidenceComplete, true);
  assert.equal(result.status, "evidence-complete-unapproved");
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});

test("registry rejects missing, malformed, and non-object evidence", () => {
  for (const input of [null, [], "program", {}]) {
    const result = evaluateCpiProgramRegistryEvidence(input);
    assert.equal(result.accepted, false);
    assert.equal(result.status, "rejected");
    assert.equal(result.approved, false);
    assert.ok(result.reasons.length > 0);
  }
});

test("registry binds ProgramData requirements to recognized BPF loader types", () => {
  const upgradeableWithoutProgramData = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    programDataAddress: "not-applicable"
  });
  assert.equal(upgradeableWithoutProgramData.accepted, false);
  assert.ok(upgradeableWithoutProgramData.reasons.includes(
    "upgradeable BPF loader requires a canonical ProgramData address"
  ));

  for (const loaderOwner of [legacyLoaderV1, legacyLoaderV2]) {
    const legacy = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      loaderOwner,
      programDataAddress: null,
      deploymentSlot: null,
      observedAtSlot: 456,
      upgradeAuthorityPolicy: "immutable-only",
      upgradeAuthority: null
    });
    assert.equal(legacy.evidenceComplete, true, loaderOwner);
    assert.equal(legacy.approved, false);

    const legacyWithProgramData = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      loaderOwner,
      programDataAddress: keyA,
      deploymentSlot: null,
      observedAtSlot: 456
    });
    assert.equal(legacyWithProgramData.accepted, false, loaderOwner);

    const fabricatedLegacyDeploymentSlot = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(), loaderOwner, programDataAddress: null,
      deploymentSlot: 123, observedAtSlot: 456,
      upgradeAuthorityPolicy: "immutable-only", upgradeAuthority: null
    });
    assert.equal(fabricatedLegacyDeploymentSlot.accepted, false, loaderOwner);

    const legacyWithPinnedAuthority = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      loaderOwner,
      programDataAddress: null,
      deploymentSlot: null,
      observedAtSlot: 456,
      upgradeAuthorityPolicy: "pinned-authority",
      upgradeAuthority: keyB
    });
    assert.equal(legacyWithPinnedAuthority.accepted, false, loaderOwner);
  }

  const unknownLoader = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    loaderOwner: keyB
  });
  assert.equal(unknownLoader.accepted, false);
  assert.ok(unknownLoader.reasons.includes("loaderOwner is not a supported BPF loader"));
});

test("upgradeable evidence requires an observation slot at or after deployment", () => {
  const missingObservationSlot = validEvidence();
  delete missingObservationSlot.observedAtSlot;
  const missingResult = evaluateCpiProgramRegistryEvidence(missingObservationSlot);
  assert.equal(missingResult.accepted, false);
  assert.ok(missingResult.reasons.includes(
    "upgradeable BPF loader requires a positive observedAtSlot"
  ));

  for (const observedAtSlot of [0, -1, Number.MAX_SAFE_INTEGER + 1]) {
    const result = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      observedAtSlot
    });
    assert.equal(result.accepted, false, String(observedAtSlot));
    assert.ok(result.reasons.includes(
      "upgradeable BPF loader requires a positive observedAtSlot"
    ));
  }

  const beforeDeployment = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    observedAtSlot: 122
  });
  assert.equal(beforeDeployment.accepted, false);
  assert.ok(beforeDeployment.reasons.includes(
    "observedAtSlot must not precede deploymentSlot"
  ));

  const atDeployment = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    observedAtSlot: 123
  });
  assert.equal(atDeployment.evidenceComplete, true);
  assert.equal(atDeployment.approved, false);
});

test("upgradeable ProgramData address cannot alias the program address", () => {
  const programAddress = "So11111111111111111111111111111111111111112";
  const result = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    programId: programAddress,
    programDataAddress: programAddress
  });
  assert.equal(result.accepted, false);
  assert.ok(result.reasons.includes(
    "ProgramData address must differ from the program address"
  ));
});

test("registry rejects malformed keys, deployment slots, and binary hashes", () => {
  const mutations = [
    { programId: "not-a-key" },
    { loaderOwner: "not-a-key" },
    { programDataAddress: "not-a-key" },
    { deploymentSlot: -1 },
    { deploymentSlot: 0 },
    { deploymentSlot: Number.MAX_SAFE_INTEGER + 1 },
    { deployedBinarySha256: "A".repeat(64) },
    { deployedBinarySha256: "not-a-hash" }
  ];
  for (const mutation of mutations) {
    const result = evaluateCpiProgramRegistryEvidence({ ...validEvidence(), ...mutation });
    assert.equal(result.accepted, false, JSON.stringify(mutation));
  }
});

test("registry rejects missing review evidence and unknown upgrade policy", () => {
  const mutations = [
    { finalizedEvidence: false },
    { binaryIdentityReviewed: false },
    { variantMappingReviewed: false },
    { poolOwnershipReviewed: false },
    { accountPrivilegesReviewed: false },
    { reviewReference: "" },
    { upgradeAuthorityPolicy: "unknown" },
    { upgradeAuthorityPolicy: "immutable-only", upgradeAuthority: keyA },
    { upgradeAuthorityPolicy: "pinned-authority", upgradeAuthority: null }
  ];
  for (const mutation of mutations) {
    const result = evaluateCpiProgramRegistryEvidence({ ...validEvidence(), ...mutation });
    assert.equal(result.accepted, false, JSON.stringify(mutation));
  }
});

test("registry accepts multiple dense supported swap variants", () => {
  const result = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    supportedSwapVariants: ["Raydium", "Orca", "Meteora"]
  });
  assert.equal(result.evidenceComplete, true);
  assert.equal(result.approved, false);
});

test("registry rejects empty, duplicate, or malformed swap variant mappings", () => {
  for (const supportedSwapVariants of [[], ["Raydium", "Raydium"], ["Raydium", ""], "Raydium"]) {
    const result = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      supportedSwapVariants
    });
    assert.equal(result.accepted, false);
  }
});

test("registry rejects oversized and control-character evidence strings", () => {
  const oversizedFields = [
    { decoderVersion: "v".repeat(129) },
    { evidenceVersion: "v".repeat(65) },
    { reviewReference: "r".repeat(513) },
    { supportedSwapVariants: ["x".repeat(65)] }
  ];
  for (const mutation of oversizedFields) {
    const result = evaluateCpiProgramRegistryEvidence({ ...validEvidence(), ...mutation });
    assert.equal(result.accepted, false, JSON.stringify(mutation).slice(0, 100));
    assert.equal(result.approved, false);
  }

  for (const mutation of [
    { decoderVersion: "decoder\nversion" },
    { evidenceVersion: "version\u0000" },
    { reviewReference: "review\u007fref" },
    { supportedSwapVariants: ["Raydium\u001b"] }
  ]) {
    const result = evaluateCpiProgramRegistryEvidence({ ...validEvidence(), ...mutation });
    assert.equal(result.accepted, false);
    assert.equal(result.approved, false);
  }
});

test("registry rejects leading and trailing whitespace in evidence strings", () => {
  const mutations = [
    { decoderVersion: " decoder-v1" },
    { evidenceVersion: "registry-v1 " },
    { reviewReference: " review-123" },
    { supportedSwapVariants: ["Raydium "] },
    { supportedSwapVariants: ["   "] }
  ];
  for (const mutation of mutations) {
    const result = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      ...mutation
    });
    assert.equal(result.accepted, false, JSON.stringify(mutation));
    assert.equal(result.approved, false);
    assert.equal(result.cpiVerification, false);
    assert.equal(result.semanticInstructionVerification, false);
  }
});

test("upgradeable evidence requires a pinned canonical authority", () => {
  const valid = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    upgradeAuthorityPolicy: "pinned-authority",
    upgradeAuthority: keyB
  });
  assert.equal(valid.evidenceComplete, true);
  assert.equal(valid.approved, false);
});


test("registry validates base58 addresses decode to exactly 32 bytes", () => {
  const invalidAddresses = [
    "1111111111111111111111111111111",
    "111111111111111111111111111111111",
    "0".repeat(32),
    "z".repeat(44)
  ];
  for (const programId of invalidAddresses) {
    const result = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      programId
    });
    assert.equal(result.accepted, false, programId);
  }

  for (const [programId, programDataAddress] of [[keyA, keyB], [keyB, keyA]]) {
    const result = evaluateCpiProgramRegistryEvidence({
      ...validEvidence(),
      programId,
      programDataAddress
    });
    assert.equal(result.evidenceComplete, true, programId);
    assert.equal(result.approved, false);
  }
});

test("registry rejects unknown evidence fields instead of silently ignoring claims", () => {
  const result = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    approved: true,
    cpiVerification: true,
    semanticInstructionVerification: true
  });
  assert.equal(result.accepted, false);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
  assert.ok(result.reasons.some(reason => reason === "unknown evidence field: approved"));
});

test("registry rejects hidden non-enumerable evidence claims", () => {
  const entry = validEvidence();
  Object.defineProperty(entry, "deployedBinarySha256", {
    value: "a".repeat(64),
    enumerable: false,
    configurable: true
  });
  const result = evaluateCpiProgramRegistryEvidence(entry);
  assert.equal(result.accepted, false);
  assert.equal(result.approved, false);
  assert.ok(result.reasons.includes(
    "non-enumerable evidence property is not allowed: deployedBinarySha256"
  ));
});

test("registry rejects symbol-keyed evidence claims", () => {
  const entry = validEvidence();
  entry[Symbol("approved")] = true;
  const result = evaluateCpiProgramRegistryEvidence(entry);
  assert.equal(result.accepted, false);
  assert.equal(result.approved, false);
  assert.ok(result.reasons.includes("unknown evidence field: [symbol]"));
});

test("registry rejects accessor-backed and prototype-inherited evidence fields", () => {
  const inherited = Object.assign(Object.create({ programId: keyA }), validEvidence());
  delete inherited.programId;
  const inheritedResult = evaluateCpiProgramRegistryEvidence(inherited);
  assert.equal(inheritedResult.accepted, false);
  assert.ok(inheritedResult.reasons.includes("registry entry must have a plain object prototype"));

  let getterExecuted = false;
  const accessor = validEvidence();
  Object.defineProperty(accessor, "deployedBinarySha256", {
    enumerable: true,
    get() {
      getterExecuted = true;
      throw new Error("untrusted getter executed");
    }
  });
  const accessorResult = evaluateCpiProgramRegistryEvidence(accessor);
  assert.equal(getterExecuted, false, "validation must not invoke untrusted accessors");
  assert.equal(accessorResult.accepted, false);
  assert.equal(accessorResult.approved, false);
  assert.ok(accessorResult.reasons.includes(
    "accessor property is not allowed: deployedBinarySha256"
  ));

  const customPrototype = Object.assign(Object.create({}), validEvidence());
  const customPrototypeResult = evaluateCpiProgramRegistryEvidence(customPrototype);
  assert.equal(customPrototypeResult.accepted, false);
  assert.equal(customPrototypeResult.approved, false);
  assert.ok(customPrototypeResult.reasons.includes(
    "registry entry must have a plain object prototype"
  ));

  const hostilePrototypeProxy = new Proxy(validEvidence(), {
    getPrototypeOf() { throw new Error("hostile proxy trap"); }
  });
  const proxyResult = evaluateCpiProgramRegistryEvidence(hostilePrototypeProxy);
  assert.equal(proxyResult.accepted, false);
  assert.equal(proxyResult.approved, false);
  assert.deepEqual(proxyResult.reasons, [
    "registry entry could not be safely inspected"
  ]);

  const hostileArrayProxy = new Proxy(["Raydium"], {
    ownKeys() { throw new Error("hostile array proxy trap"); }
  });
  const arrayProxyResult = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    supportedSwapVariants: hostileArrayProxy
  });
  assert.equal(arrayProxyResult.accepted, false);
  assert.equal(arrayProxyResult.approved, false);
  assert.deepEqual(arrayProxyResult.reasons, [
    "registry entry could not be safely inspected"
  ]);
});

test("registry rejects sparse, accessor-backed, and decorated swap variant arrays", () => {
  const sparse = new Array(2);
  sparse[0] = "Raydium";
  const sparseResult = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    supportedSwapVariants: sparse
  });
  assert.equal(sparseResult.accepted, false);

  let getterExecuted = false;
  const accessorArray = [];
  Object.defineProperty(accessorArray, "0", {
    enumerable: true,
    get() {
      getterExecuted = true;
      throw new Error("variant getter must not execute");
    }
  });
  accessorArray.length = 1;
  const accessorResult = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    supportedSwapVariants: accessorArray
  });
  assert.equal(getterExecuted, false);
  assert.equal(accessorResult.accepted, false);
  assert.equal(accessorResult.approved, false);

  const decorated = ["Raydium"];
  decorated.unreviewed = "InjectedVariant";
  const decoratedResult = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    supportedSwapVariants: decorated
  });
  assert.equal(decoratedResult.accepted, false);

  class VariantList extends Array {}
  const subclassResult = evaluateCpiProgramRegistryEvidence({
    ...validEvidence(),
    supportedSwapVariants: new VariantList("Raydium")
  });
  assert.equal(subclassResult.accepted, false);
});

test("registry set requires unique programs and one-to-one Jupiter variant mappings", () => {
  const one = validEvidence();
  const valid = evaluateCpiProgramRegistrySet([one]);
  assert.equal(valid.accepted, true);
  assert.equal(valid.status, "evidence-complete-unapproved");
  assert.equal(valid.programCount, 1);
  assert.equal(valid.variantCount, 1);
  assert.equal(valid.approved, false);
  assert.equal(valid.cpiVerification, false);
  assert.equal(valid.semanticInstructionVerification, false);

  const duplicateProgram = evaluateCpiProgramRegistrySet([
    validEvidence(), validEvidence()
  ]);
  assert.equal(duplicateProgram.accepted, false);
  assert.ok(duplicateProgram.reasons.some(reason => reason.includes("duplicate DEX program ID")));

  const conflictingVariant = validEvidence();
  conflictingVariant.programId = "Vote111111111111111111111111111111111111111";
  const collision = evaluateCpiProgramRegistrySet([validEvidence(), conflictingVariant]);
  assert.equal(collision.accepted, false);
  assert.ok(collision.reasons.some(reason =>
    reason.includes("maps to multiple DEX programs: Raydium")));
});

test("registry set rejects empty, sparse, decorated, and hostile arrays", () => {
  assert.equal(evaluateCpiProgramRegistrySet([]).accepted, false);
  const sparse = new Array(2);
  sparse[0] = validEvidence();
  assert.equal(evaluateCpiProgramRegistrySet(sparse).accepted, false);
  const decorated = [validEvidence()];
  decorated.extra = true;
  assert.equal(evaluateCpiProgramRegistrySet(decorated).accepted, false);
  const hostile = new Proxy([validEvidence()], {
    ownKeys() { throw new Error("hostile registry set"); }
  });
  const result = evaluateCpiProgramRegistrySet(hostile);
  assert.equal(result.accepted, false);
  assert.equal(result.approved, false);
  assert.deepEqual(result.reasons, ["registry set could not be safely inspected"]);
});

test("registry set snapshots proxy evidence once before validating variant ownership", () => {
  const target = validEvidence();
  let variantDescriptorReads = 0;
  const changingEntry = new Proxy(target, {
    getOwnPropertyDescriptor(object, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(object, property);
      if (property === "supportedSwapVariants" && descriptor) {
        variantDescriptorReads++;
        if (variantDescriptorReads > 1) {
          return { ...descriptor, value: ["Whirlpool"] };
        }
      }
      return descriptor;
    }
  });
  const second = validEvidence();
  second.programId = "Vote111111111111111111111111111111111111111";
  second.supportedSwapVariants = ["Whirlpool"];

  const result = evaluateCpiProgramRegistrySet([changingEntry, second]);
  assert.equal(variantDescriptorReads, 1);
  assert.equal(result.accepted, true);
  assert.equal(result.evidenceComplete, true);
  assert.equal(result.programCount, 2);
  assert.equal(result.variantCount, 2);
  assert.equal(result.approved, false);
  assert.equal(result.cpiVerification, false);
  assert.equal(result.semanticInstructionVerification, false);
});
