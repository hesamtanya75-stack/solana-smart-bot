import { test } from "node:test";
import assert from "node:assert/strict";
import { getRegistryJson } from "../scripts/verify-helius-laserstream-binaries.mjs";

test("npm registry metadata requests reject redirects before following them", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls += 1;
    assert.equal(String(url), "https://registry.npmjs.org/example/1.0.0");
    assert.equal(options.redirect, "error");
    // Native fetch rejects a redirect when redirect:error is selected. This
    // mock models that behavior and proves no second destination is requested.
    throw new TypeError("fetch failed: redirect mode is error");
  };

  try {
    await assert.rejects(
      getRegistryJson("https://registry.npmjs.org/example/1.0.0"),
      /redirect mode is error/
    );
    assert.equal(calls, 1, "the registry request must not follow a redirect");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("npm registry metadata helper rejects non-registry URLs before network access", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error("unexpected network access");
  };

  try {
    await assert.rejects(
      getRegistryJson("https://127.0.0.1/internal"),
      /HTTPS npm registry origin/
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
