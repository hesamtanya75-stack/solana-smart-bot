export { HistoricalCaptureManifestCursor } from "../../historical-token-account-capture-cursor.mjs";

export default {
  async fetch() {
    return new Response("HistoricalCaptureManifestCursor runtime test worker");
  }
};
