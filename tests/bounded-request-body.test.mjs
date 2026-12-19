import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedRequestText } from "../bounded-request-body.js";

test("reads request bodies incrementally and reports exact UTF-8 byte length", async () => {
  const request = new Request("https://worker.test", {
    method: "POST",
    body: "hello 🌍"
  });
  const result = await readBoundedRequestText(request, 16);
  assert.equal(result.text, "hello 🌍");
  assert.equal(result.byteLength, new TextEncoder().encode("hello 🌍").byteLength);
});

test("cancels an oversized request stream before buffering the remainder", async () => {
  let cancelled = false;
  const request = {
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(9));
        controller.enqueue(new Uint8Array(9));
      },
      cancel() { cancelled = true; }
    })
  };
  await assert.rejects(readBoundedRequestText(request, 16), error => {
    assert.equal(error.code, "BODY_TOO_LARGE");
    return true;
  });
  assert.equal(cancelled, true);
});

test("rejects invalid UTF-8 and unavailable request streams", async () => {
  const invalid = {
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([0xc3, 0x28]));
        controller.close();
      }
    })
  };
  await assert.rejects(readBoundedRequestText(invalid, 8), /not valid UTF-8/);
  await assert.rejects(readBoundedRequestText({ body: {} }, 8), /stream is unavailable/);
});

test("accepts an empty body without requiring a stream", async () => {
  assert.deepEqual(await readBoundedRequestText({ body: null }, 0), {
    text: "",
    byteLength: 0
  });
});
