/**
 * Read an HTTP request body with an incremental UTF-8 byte limit.
 * Never buffers more than maxBytes; oversized streams are cancelled.
 */
export async function readBoundedRequestText(request, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new TypeError("Request body limit is invalid");
  }
  const reader = request?.body?.getReader?.();
  if (!reader) {
    if (request?.body === null) return { text: "", byteLength: 0 };
    throw new Error("Request body stream is unavailable");
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("Request body stream is invalid");
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        const error = new Error("Request body exceeds the safe size limit");
        error.code = "BODY_TOO_LARGE";
        throw error;
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error?.code === "BODY_TOO_LARGE") throw error;
    throw new Error("Request body could not be read");
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      byteLength: total
    };
  } catch {
    throw new Error("Request body is not valid UTF-8");
  }
}
