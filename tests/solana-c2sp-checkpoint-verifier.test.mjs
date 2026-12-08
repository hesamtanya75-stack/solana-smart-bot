import test from "node:test";
import assert from "node:assert/strict";
import { verifyC2spCheckpointWitnessQuorum } from "../solana-c2sp-checkpoint-verifier.js";

// Historical public staging checkpoint fixture. These public keys are test vectors only,
// not a selected production trust policy or project enrollment.
const checkpoint = `log2025-1.rekor.sigstore.dev
239530492
hoZ5mJ4aHXpY8VZC5kRe4iqFEbBAzva5a7b/C7qulNE=

— witness.gdbsecurity.com oTmPcwAAAABrGHHM24PSgZMKTB8p+KO5UpAxFDGWaTS9/sWSVAtRcrHZV2+qVd4KVbiPvIBueEYXsd86I6V91s5SvW/m8p4cNaeZBw==
— staging.witness.transparency.goog/ring-any-bells LhqNyQAAAABrGHHLaUzI53dMQ0DH+WrgBb6yHt0zLnzTlaEDa39zEfuuTkfN+3hdwRVzJAo7x43WNXqWVFfKMkPQPWbX9euVU10DDA==
`;

const witnesses = [
  {
    name: "witness.gdbsecurity.com",
    administrativeDomain: "gdbsecurity.com",
    vkey: "witness.gdbsecurity.com+a1398f73+BAbIijGonVIk3ikDac+KKlSm1ELHOzcddhjjB6zB4BNf"
  },
  {
    name: "staging.witness.transparency.goog/ring-any-bells",
    administrativeDomain: "transparency.goog",
    vkey: "staging.witness.transparency.goog/ring-any-bells+2e1a8dc9+BG5JTpLc3FJtwzgh1Uv+Qelz9qeOH2bfWjS1s0s+y4rL"
  }
];

test("verifies two independent Ed25519 C2SP cosignatures on the same Rekor v2 checkpoint", () => {
  const result = verifyC2spCheckpointWitnessQuorum({
    checkpoint,
    expectedOrigin: "log2025-1.rekor.sigstore.dev",
    witnesses,
    quorum: 2,
    maxWitnessSkewSeconds: 2
  });
  assert.equal(result.ok, true);
  assert.equal(result.treeSize, "239530492");
  assert.deepEqual(
    result.verifiedWitnesses.map(w => w.administrativeDomain).sort(),
    ["gdbsecurity.com", "transparency.goog"]
  );
  assert.equal(result.timeSkewSeconds, 1);
});

test("rejects a changed checkpoint body", () => {
  const tampered = checkpoint.replace("239530492", "239530493");
  const result = verifyC2spCheckpointWitnessQuorum({
    checkpoint: tampered,
    expectedOrigin: "log2025-1.rekor.sigstore.dev",
    witnesses,
    quorum: 2
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid-trusted-witness-signature");
});

test("rejects duplicate administrative domains before trusting signatures", () => {
  const duplicate = [witnesses[0], { ...witnesses[1], administrativeDomain: "gdbsecurity.com" }];
  const result = verifyC2spCheckpointWitnessQuorum({
    checkpoint,
    expectedOrigin: "log2025-1.rekor.sigstore.dev",
    witnesses: duplicate,
    quorum: 2
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid-witness-policy");
});

test("rejects a one-witness policy", () => {
  const result = verifyC2spCheckpointWitnessQuorum({
    checkpoint,
    expectedOrigin: "log2025-1.rekor.sigstore.dev",
    witnesses: [witnesses[0]],
    quorum: 2
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid-witness-policy");
});

test("rejects duplicate signatures from the same witness", () => {
  const duplicate = checkpoint + checkpoint.split("\n").find(line => line.startsWith("— witness.gdbsecurity.com ")) + "\n";
  const result = verifyC2spCheckpointWitnessQuorum({
    checkpoint: duplicate,
    expectedOrigin: "log2025-1.rekor.sigstore.dev",
    witnesses,
    quorum: 2
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "duplicate-witness-signature");
});

test("rejects a checkpoint for a different origin", () => {
  const result = verifyC2spCheckpointWitnessQuorum({
    checkpoint,
    expectedOrigin: "other-log.example",
    witnesses,
    quorum: 2
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid-checkpoint");
});

test("does not invoke witness identity getters", () => {
  let getterCalls = 0;
  const hostile = {
    administrativeDomain: "evil.example",
    vkey: witnesses[0].vkey
  };
  Object.defineProperty(hostile, "name", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return witnesses[0].name;
    }
  });
  const result = verifyC2spCheckpointWitnessQuorum({
    checkpoint,
    expectedOrigin: "log2025-1.rekor.sigstore.dev",
    witnesses: [hostile, witnesses[1]],
    quorum: 2
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid-witness-policy");
  assert.equal(getterCalls, 0);
});
