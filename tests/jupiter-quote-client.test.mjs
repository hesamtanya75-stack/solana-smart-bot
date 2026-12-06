import test from "node:test";
import assert from "node:assert/strict";
import { fetchJupiterQuote } from "../jupiter-quote-client.js";

const inputMint = "So11111111111111111111111111111111111111112";
const outputMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const amountAtomic = "100000000";
const validBody = {
  inputMint, outputMint, inAmount: amountAtomic, outAmount: "12000000", router: "metis",
  requestId: "request-123", feeBps: 2, priceImpactPct: "0.01",
  transaction: null
};
function response(body, status = 200, headers = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status, headers
  });
}

test("requests Jupiter V2 quote without wallet taker or transaction", async () => {
  let requested;
  const result = await fetchJupiterQuote({
    inputMint, outputMint, amountAtomic, apiKey: "secret-key",
    now: () => 123456,
    fetchImpl: async (url, options) => {
      requested = { url: new URL(url), options };
      return response(validBody);
    }
  });
  assert.equal(requested.url.origin + requested.url.pathname, "https://api.jup.ag/swap/v2/order");
  assert.equal(requested.url.searchParams.get("amount"), amountAtomic);
  assert.equal(requested.url.searchParams.has("taker"), false);
  assert.equal(requested.options.headers["x-api-key"], "secret-key");
  assert.equal(requested.options.redirect, "error");
  assert.equal(result.outputAmountAtomic, "12000000");
  assert.equal(result.fetchedAt, 123456);
  assert.equal(result.evidenceClass, "provider-response-unverified");
  assert.equal(Object.hasOwn(result, "transaction"), false);
  assert.equal(Object.hasOwn(result, "trusted"), false);
});

test("rejects mint strings whose decoded public key width is invalid", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint: "11111111111111111111111111111111111111111111", outputMint, amountAtomic,
    fetchImpl: async () => response(validBody)
  }), /valid-looking/);
});

test("rejects mismatched mint or amount response", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response({ ...validBody, inAmount: "999" })
  }), /does not match/);
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response({ ...validBody, outputMint: inputMint })
  }), /does not match/);
});

test("requires explicit response mints to match the quote request", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => {
      const { inputMint: _inputMint, ...withoutInputMint } = validBody;
      return response(withoutInputMint);
    }
  }), /does not match/);
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => {
      const { outputMint: _outputMint, ...withoutOutputMint } = validBody;
      return response(withoutOutputMint);
    }
  }), /does not match/);
});

test("rejects every non-null transaction field to maintain quote-only boundary", async () => {
  for (const transaction of ["base64", "", false, {}]) {
    await assert.rejects(fetchJupiterQuote({
      inputMint, outputMint, amountAtomic,
      fetchImpl: async () => response({ ...validBody, transaction })
    }), /quote-only/);
  }
  const result = await fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response({ ...validBody, transaction: null })
  });
  assert.equal(result.evidenceClass, "provider-response-unverified");
});

test("fails closed on HTTP, JSON, and invalid input", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response({}, 429)
  }), /HTTP 429/);
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => new Response("{", { status: 200 })
  }), /valid JSON/);
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic: "1e8",
    fetchImpl: async () => response(validBody)
  }), /positive integer/);
});

test("never includes API key in provider error messages", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic, apiKey: "sensitive-value",
    fetchImpl: async () => { throw Error("sensitive-value network trace"); }
  }), error => {
    assert.doesNotMatch(error.message, /sensitive-value/);
    return true;
  });
});

test("rejects a response that explicitly substitutes the input mint", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response({ ...validBody, inputMint: outputMint })
  }), /does not match/);
});

test("keeps provenance unverified even when the response is well-formed", async () => {
  const result = await fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response({ ...validBody, inputMint, outputMint })
  });
  assert.equal(result.evidenceClass, "provider-response-unverified");
  assert.equal(Object.hasOwn(result, "trusted"), false);
});

test("does not promote provider-supplied signatures, attestations, or trust claims", async () => {
  const spoofedClaims = {
    signature: "provider-signature-shaped-but-unverified",
    providerSignature: "provider-signature-shaped-but-unverified",
    witnessSignature: "witness-signature-shaped-but-unverified",
    attestation: { algorithm: "ed25519", keyId: "caller-selected", value: "not-verified" },
    trustRoot: "caller-selected",
    providerVerified: true,
    witnessVerified: true,
    trusted: true,
    evidenceClass: "provider-verified"
  };
  const result = await fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response({ ...validBody, ...spoofedClaims })
  });
  assert.equal(result.evidenceClass, "provider-response-unverified");
  assert.equal(Object.hasOwn(result, "trusted"), false);
  assert.equal(Object.hasOwn(result, "providerVerified"), false);
  assert.equal(Object.hasOwn(result, "witnessVerified"), false);
  assert.equal(Object.hasOwn(result, "signature"), false);
  assert.equal(Object.hasOwn(result, "attestation"), false);
});

test("bounds declared and actual Jupiter quote response size before JSON parsing", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response("{}", 200, { "Content-Length": "65537" })
  }), /safe size limit/);
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response(" ".repeat(65537))
  }), /safe size limit/);
});

test("rejects malformed declared quote response length", async () => {
  await assert.rejects(fetchJupiterQuote({
    inputMint, outputMint, amountAtomic,
    fetchImpl: async () => response(JSON.stringify(validBody), 200, { "Content-Length": "unknown" })
  }), /safe size limit/);
});
