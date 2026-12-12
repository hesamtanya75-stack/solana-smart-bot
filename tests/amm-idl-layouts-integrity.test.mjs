import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import manifest from "../amm-idl-layouts.json" with { type: "json" };

const SHA1 = /^[0-9a-f]{40}$/;

test("pinned AMM manifest declares a read-only, unreconciled purpose", () => {
  assert.equal(manifest.schemaVersion, 1);
  assert.match(manifest.purpose, /read-only/i);
  assert.match(manifest.purpose, /not proof/i);
  assert.ok(manifest.protocols && typeof manifest.protocols === "object");
  assert.ok(Object.keys(manifest.protocols).length > 0);
});

test("every AMM program ID is canonical and unique", () => {
  const programIds = [];
  for (const [protocol, entry] of Object.entries(manifest.protocols)) {
    assert.ok(protocol.length > 0);
    assert.equal(new PublicKey(entry.programId).toBase58(), entry.programId);
    programIds.push(entry.programId);
  }
  assert.equal(new Set(programIds).size, programIds.length);
});

test("every source reference is pinned to an immutable commit and artifact", () => {
  for (const [protocol, entry] of Object.entries(manifest.protocols)) {
    const source = entry.source;
    assert.ok(source && typeof source.repository === "string" && source.repository.length > 0, protocol);
    assert.match(source.commit, SHA1, protocol + " source commit");
    assert.ok(
      [source.path, source.idlArtifact, source.generatedInstructionPath].some(
        value => typeof value === "string" && value.length > 0
      ),
      protocol + " source artifact path"
    );
    assert.ok(
      [source.metadataVersion, source.sdkVersion].some(
        value => typeof value === "string" && value.length > 0
      ),
      protocol + " source version"
    );
    const blobShas = Object.entries(source)
      .filter(([key]) => key.toLowerCase().endsWith("blobsha"))
      .map(([, value]) => value);
    assert.ok(blobShas.length > 0, protocol + " source blob SHA");
    for (const blobSha of blobShas) assert.match(blobSha, SHA1, protocol + " blob SHA");
    assert.match(source.onchainReconciliation, /^not-performed\b/i, protocol + " reconciliation boundary");
  }
});

test("every pinned instruction has a unique discriminator and exact typed account-role tuples", () => {
  for (const [protocol, entry] of Object.entries(manifest.protocols)) {
    const instructions = entry.instructions;
    assert.ok(instructions && Object.keys(instructions).length > 0, protocol);
    const discriminators = [];
    for (const [instruction, definition] of Object.entries(instructions)) {
      assert.ok(instruction.length > 0);
      assert.ok(Array.isArray(definition.discriminator));
      assert.equal(definition.discriminator.length, 8);
      assert.ok(definition.discriminator.every(
        byte => Number.isInteger(byte) && byte >= 0 && byte <= 255
      ));
      discriminators.push(definition.discriminator.join(","));
      assert.ok(Array.isArray(definition.accounts) && definition.accounts.length > 0);
      const roles = [];
      for (const tuple of definition.accounts) {
        assert.ok(Array.isArray(tuple) && tuple.length === 4);
        assert.equal(typeof tuple[0], "string");
        assert.ok(tuple[0].length > 0);
        assert.equal(typeof tuple[1], "boolean");
        assert.equal(typeof tuple[2], "boolean");
        assert.equal(typeof tuple[3], "boolean");
        roles.push(tuple[0]);
      }
      assert.equal(new Set(roles).size, roles.length, protocol + "." + instruction + " duplicate roles");
    }
    assert.equal(
      new Set(discriminators).size,
      discriminators.length,
      protocol + " duplicate instruction discriminators"
    );
  }
});

test("all pinned manifests remain explicitly unreconciled with deployed program data", () => {
  for (const [protocol, entry] of Object.entries(manifest.protocols)) {
    assert.match(entry.source.onchainReconciliation, /^not-performed\b/i, protocol);
  }
});
