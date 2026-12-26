// Runs ONLY worker.js's paper scheduler. Wallet and live-trading settings are removed from env first.
// (Kept in its own file because the build step repoints staging-worker.js's "./worker.js" import.)
import paper from "./worker.js";

export function paperEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/LIVE|WALLET|PRIVATE|SECRET_KEY|SEED/i.test(name)));
}

export async function paperBotScheduled(event, env, ctx) {
  const jobs = [];
  await paper.scheduled(event, paperEnv(env), { waitUntil: p => jobs.push(p) });
  ctx.waitUntil(Promise.all(jobs).catch(e => console.error("server paper bot failed", e?.message)));
}
