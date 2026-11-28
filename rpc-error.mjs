export function createHttpStatusError(status, retryAfter = null) {
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    throw new TypeError("HTTP status must be a valid integer status code");
  }
  const error = new Error("HTTP " + status);
  error.name = "HttpStatusError";
  error.status = status;
  if (typeof retryAfter === "string" && retryAfter.length <= 128) {
    error.retryAfter = retryAfter;
  }
  return error;
}

export function getSafeRpcErrorCode(error) {
  const status = error?.status;
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    return "HTTP_" + status;
  }
  const rawCode = error?.cause?.code || error?.cause?.name ||
    error?.code || error?.name || "network error";
  return String(rawCode).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) || "network error";
}
