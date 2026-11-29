import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const workflow = readFileSync(
  new URL("../.github/workflows/devnet-manual-lifecycle.yml", import.meta.url),
  "utf8"
);

test("funded manual Devnet lifecycle requires trusted main dispatch and explicit boolean opt-in", () => {
  assert.match(workflow, /workflow_dispatch:[\s\S]*run_funded_devnet_lifecycle:[\s\S]*type: boolean[\s\S]*default: false/);
  const fundedStart = workflow.indexOf("  funded-devnet-lifecycle:");
  const skippedStart = workflow.indexOf("  report-funded-devnet-skipped:", fundedStart);
  assert.notEqual(fundedStart, -1);
  assert.notEqual(skippedStart, -1);
  const fundedJob = workflow.slice(fundedStart, skippedStart);

  assert.match(fundedJob, /github\.event_name\s*==\s*'workflow_dispatch'/);
  assert.match(fundedJob, /github\.ref\s*==\s*'refs\/heads\/main'/);
  assert.match(fundedJob, /inputs\.run_funded_devnet_lifecycle\s*==\s*true/);
  assert.match(fundedJob, /environment:\s*devnet-funded/);
  assert.match(fundedJob, /DEVNET_RPC_URL:\s*\$\{\{\s*secrets\.DEVNET_RPC_URL\s*\}\}/);
  assert.match(fundedJob, /ref:\s*\$\{\{\s*github\.sha\s*\}\}/);
  assert.doesNotMatch(fundedJob, /pull_request\.head\.sha/);
  assert.match(fundedJob, /node scripts\/devnet-signed-lifecycle\.mjs/);
});

test("unapproved manual Devnet dispatch reports skipped without signing or submission", () => {
  const skippedStart = workflow.indexOf("  report-funded-devnet-skipped:");
  assert.notEqual(skippedStart, -1);
  const skippedJob = workflow.slice(skippedStart);
  assert.match(skippedJob, /github\\.ref\\s*!=\\s*'refs\\/heads\\/main'/);\n  assert.match(skippedJob, /inputs\.run_funded_devnet_lifecycle\s*!=\s*true/);
  assert.match(skippedJob, /status.*skipped/);
  assert.match(skippedJob, /No signing or transaction submission was attempted/);
  assert.match(skippedJob, /transactionsSubmitted.*0/);
  assert.match(skippedJob, /mainnetTouched.*false/);
});

test("workflow has read-only repository permissions and does not invoke Cloudflare cleanup", () => {
  assert.match(workflow, /permissions:\s*contents:\s*read/);
  assert.doesNotMatch(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(workflow, /wrangler[^\n]*preview\s+delete/i);
});
