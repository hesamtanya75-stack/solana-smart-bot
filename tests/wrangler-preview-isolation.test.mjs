import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

test("Preview uses a distinct Workers KV namespace", () => {
  const production = config.kv_namespaces?.find(binding => binding.binding === "BOT_STATE");
  const preview = config.previews?.kv_namespaces?.find(binding => binding.binding === "BOT_STATE");
  assert.ok(production?.id, "production BOT_STATE namespace must be configured");
  assert.ok(preview?.id, "Preview BOT_STATE namespace must be configured");
  assert.notEqual(preview.id, production.id, "Preview must not share production paper-state KV");
});

test("Preview binds the paper-state Durable Object coordinator", () => {
  const production = config.durable_objects?.bindings?.find(binding => binding.name === "PAPER_STATE_COORDINATOR");
  const preview = config.previews?.durable_objects?.bindings?.find(binding => binding.name === "PAPER_STATE_COORDINATOR");
  assert.equal(production?.class_name, "PaperStateCoordinator");
  assert.equal(preview?.class_name, "PaperStateCoordinator", "Preview must route paper state through its own DO binding");
});

test("Preview binds the dedicated authentication rate limiter Durable Object", () => {
  const production = config.durable_objects?.bindings?.find(binding => binding.name === "AUTH_RATE_LIMITER");
  const preview = config.previews?.durable_objects?.bindings?.find(binding => binding.name === "AUTH_RATE_LIMITER");
  assert.equal(production?.class_name, "MfaRateLimiter");
  assert.equal(preview?.class_name, "MfaRateLimiter", "Preview must bind the authentication limiter");
});

test("Durable Object SQLite migration declares each class once for first-time namespace creation", () => {
  const migrations = config.migrations || [];
  assert.equal(migrations.length, 1, "keep the migration history stable; do not append duplicate class creations");
  assert.equal(migrations[0]?.tag, "v1");
  assert.deepEqual(new Set(migrations[0]?.new_sqlite_classes || []), new Set([
    "PaperStateCoordinator",
    "LiveOrderLedgerObject",
    "MfaRateLimiter"
  ]));
  for (const name of ["PAPER_STATE_COORDINATOR", "LIVE_ORDER_LEDGER", "AUTH_RATE_LIMITER"]) {
    assert.equal(config.durable_objects?.bindings?.filter(binding => binding.name === name).length, 1,
      `Durable Object binding ${name} must be unique`);
  }
});

test("Preview asset diagnostics are routed through the Worker", () => {
  assert.ok(config.assets?.run_worker_first?.includes("/asset-check"));
});

test("Worker exposes Cloudflare-generated version metadata instead of a stale hardcoded build hash", () => {
  assert.equal(config.version_metadata?.binding, "CF_VERSION_METADATA");
});
test("Worker health and version routes use the runtime version ID", async () => {
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(worker, /const buildId = env\.BUILD_ID \|\| env\.CF_VERSION_METADATA\?\.id \|\| "local-unversioned"/);
  assert.match(worker, /storage: "Durable Object \(paper state\) \+ Workers KV \(sessions\/cache\)", build: buildId/);
  assert.match(worker, /build: buildId, frontend: "premium-dashboard-v2"/);
  assert.doesNotMatch(worker, /59ef112/);
});

test("root asset publishing excludes repository internals and diagnostic pages", async () => {
  const ignore = await readFile(new URL("../.assetsignore", import.meta.url), "utf8");
  const requiredPatterns = [
    ".git", ".git/**",
    ".wrangler", ".wrangler/**",
    "node_modules", "node_modules/**",
    ".github", ".github/**",
    "docs", "docs/**",
    "scripts", "scripts/**",
    "tests", "tests/**",
    "display-*.html",
    "worker.js",
    "paper-state-coordinator.js",
    "mfa-rate-limiter.js",
    "wrangler.jsonc",
    "package.json",
    "*.js", "*.mjs", "*.map",
    "*.json", "*.jsonc",
    "*.sqlite", "*.sqlite-*", "*.db", "*.db-*",
    "*backup*",
    ".env*", ".dev.vars*"
  ];
  const lines = new Set(ignore.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
  for (const pattern of requiredPatterns) {
    assert.ok(lines.has(pattern), `public assets must ignore ${pattern}`);
  }
});

test("read-only Preview smoke helper is retained for inspection but never auto-executed", async () => {
  const workflow = await readFile(new URL("../.github/workflows/cloudflare-preview.yml", import.meta.url), "utf8");
  const workerTestsWorkflow = await readFile(new URL("../.github/workflows/worker-state-tests.yml", import.meta.url), "utf8");
  const smoke = await readFile(new URL("../scripts/preview-smoke-check.mjs", import.meta.url), "utf8");
  assert.ok(workerTestsWorkflow.includes("node --check scripts/preview-smoke-check.mjs"),
    "CI must syntax-check the read-only smoke helper");
  assert.match(smoke, /Refusing to smoke-test a non-Preview URL/);
  assert.match(smoke, /EXPECTED_BUILD_ID/);
  assert.match(smoke, /nonce-only script policy/);
  assert.match(smoke, /redirect: "manual"/);
  assert.match(smoke, /Read-only only; no login, state mutation, Cron, Deno import, or chain transaction was performed/);
  assert.doesNotMatch(workflow, /preview-smoke-check\.mjs/);
  assert.doesNotMatch(workflow, /extract-preview-url\.mjs/);
});

test("PR validation does not run Preview cleanup or workflow-dispatch deletion", async () => {
  const workflow = await readFile(new URL("../.github/workflows/cloudflare-preview.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /- closed/);
  assert.doesNotMatch(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /preview_pr_number:/);
  assert.doesNotMatch(workflow, /preview delete/);
  assert.doesNotMatch(workflow, /github\.event\.action == 'closed'/);
});

test("Worker validation has no Preview namespace provisioning path", async () => {
  const workflow = await readFile(new URL("../.github/workflows/cloudflare-preview.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /Preview runtime validation did not run/);
  assert.doesNotMatch(workflow, /preview --name/);
  assert.match(workflow, /deploy --dry-run/);
});

test("PR Worker validation is read-only and never consumes Cloudflare credentials", async () => {
  const workflow = await readFile(new URL("../.github/workflows/cloudflare-preview.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes("Cloudflare Worker Validation (No Deploy)"));
  assert.ok(workflow.includes("npm test"));
  assert.ok(workflow.includes("deploy --dry-run"));
  assert.ok(workflow.includes("EXPECTED_HEAD_SHA"));
  assert.ok(workflow.includes("github.event.pull_request.head.sha"));
  assert.doesNotMatch(workflow, /secrets\.CLOUDFLARE_/);
  assert.doesNotMatch(workflow, /CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(workflow, /preview --name/);
  assert.doesNotMatch(workflow, /secret put/);
  assert.doesNotMatch(workflow, /preview delete/);
  assert.doesNotMatch(workflow, /wrangler@4\.135\.0 deploy(?! --dry-run)/);
});

test("Preview asset diagnostics identify the current reference dashboard design system", async () => {
  const worker = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  const smoke = await readFile(new URL("../scripts/preview-smoke-check.mjs", import.meta.url), "utf8");
  assert.match(worker, /hasPremiumDesign: html\.includes\('id="SB_REFERENCE_DESIGN_SYSTEM"'\) && html\.includes\("SOLANA SMART BOT"\)/);
  assert.match(worker, /hasReferenceDesignSystem: html\.includes\('id="SB_REFERENCE_DESIGN_SYSTEM"'\)/);
  assert.match(smoke, /asset\.hasReferenceDesignSystem !== true/);
  assert.doesNotMatch(smoke, /hasFinalPurpleGlass/);
});
