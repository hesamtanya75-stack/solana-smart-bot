import { DurableObject } from "cloudflare:workers";
import { HistoricalCaptureManifestCursor as Cursor } from "../../historical-token-account-capture-cursor.mjs";

export class HistoricalCaptureManifestCursor extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.cursor = new Cursor(ctx, env);
  }

  fetch(request) {
    return this.cursor.fetch(request);
  }
}

export default {
  async fetch() {
    return new Response("HistoricalCaptureManifestCursor runtime test worker");
  }
};
