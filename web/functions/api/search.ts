/**
 * POST /api/search: count one search, so we can see which words people look up.
 *
 * Privacy: only a dictionary word the site already knows (the client sends words it found) and
 * what kind of result it was. No IP, user agent, cookie or identifier is stored, and a search
 * with no match is counted without its text, since that could be anything a person typed.
 *
 * Storage: a D1 database bound as DB in the Pages dashboard (Settings → Bindings → D1 database).
 * One row per day, word and kind, with a running count: exact totals, nothing per person. The
 * table is created on first use. Without the binding (local dev without --d1, or before it is
 * set up) the request still succeeds and nothing is kept.
 * Read the counts with `npm run searches` (scripts/top-searches.mjs).
 */

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
}
interface D1Database {
  prepare(sql: string): D1Statement;
  exec(sql: string): Promise<unknown>;
}
interface Env {
  DB?: D1Database;
}
interface Context {
  request: Request;
  env: Env;
  waitUntil(p: Promise<unknown>): void;
}

/** root: opened a tree · choose: reaches several roots · unrooted: no PIE root · miss: not in the data */
const KINDS = new Set(["root", "choose", "unrooted", "miss"]);
/** a word or short phrase: letters and marks, with spaces, hyphens, apostrophes and periods inside */
const WORD = /^\p{L}[\p{L}\p{M}' .-]{0,59}$/u;

const SCHEMA = `CREATE TABLE IF NOT EXISTS searches (
  day  TEXT    NOT NULL,              -- UTC date, YYYY-MM-DD
  word TEXT    NOT NULL,              -- '' for a search that matched nothing
  kind TEXT    NOT NULL,
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, word, kind)
)`;
const UPSERT = `INSERT INTO searches (day, word, kind, n) VALUES (?1, ?2, ?3, 1)
  ON CONFLICT (day, word, kind) DO UPDATE SET n = n + 1`;

let ready: Promise<unknown> | null = null; // the table exists (checked once per isolate)

async function count(db: D1Database, word: string, kind: string) {
  ready ??= db.prepare(SCHEMA).run().catch((e) => {
    ready = null; // try again next time
    throw e;
  });
  await ready;
  await db.prepare(UPSERT).bind(new Date().toISOString().slice(0, 10), word, kind).run();
}

export async function onRequestPost({ request, env, waitUntil }: Context): Promise<Response> {
  // only the site itself may post (browsers always send Origin on a cross-site POST)
  const origin = request.headers.get("Origin");
  if (origin && new URL(origin).host !== new URL(request.url).host) return new Response(null, { status: 403 });
  if (Number(request.headers.get("Content-Length") ?? 0) > 512) return new Response(null, { status: 413 });

  let body: { kind?: unknown; word?: unknown };
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const kind = typeof body.kind === "string" ? body.kind : "";
  const word = kind === "miss" ? "" : typeof body.word === "string" ? body.word.normalize("NFC").trim() : "";
  if (!KINDS.has(kind) || (kind !== "miss" && !WORD.test(word))) return new Response(null, { status: 400 });

  // answer right away; the write finishes in the background, and a failed write is only lost
  if (env.DB) waitUntil(count(env.DB, word, kind).catch(() => {}));
  return new Response(null, { status: 204 });
}

/** Anything but POST: say so, rather than falling through to the site's page. */
export const onRequest = (): Response => new Response(null, { status: 405, headers: { Allow: "POST" } });
