import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Worker build metadata prefers runtime version ID and CI verifies exact PR or push checkout", () => {
  const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const workflow = readFileSync(new URL("../.github/workflows/cloudflare-preview.yml", import.meta.url), "utf8");

  assert.match(
    worker,
    /env\.BUILD_ID\s*\|\|\s*env\.CF_VERSION_METADATA\?\.id\s*\|\|\s*"local-unversioned"/,
    "prefer an explicit build ID, then Cloudflare's runtime version ID"
  );
  assert.ok(workflow.includes("ref: \${{ github.event.pull_request.head.sha || github.sha }}"),
    "CI must check out the exact PR head or pushed commit");
  assert.ok(workflow.includes("EXPECTED_HEAD_SHA: \${{ github.event.pull_request.head.sha || github.sha }}"),
    "CI must verify the exact PR head or pushed commit SHA");
  assert.ok(workflow.includes("push:\n    branches:\n      - security/settlement-proof-ledger-enforcement"),
    "safe dashboard validation must run on pushes to the PR branch");
  assert.doesNotMatch(workflow, /--var BUILD_ID:/,
    "non-deploying validation must not inject a Preview-only build variable");
});
