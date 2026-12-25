// Leaderboard for Christmas Dance-Off Showdown.
// GET  /api/scores  -> { boards: { Easy: [...], Normal: [...], Crazy: [...] } }
// POST /api/scores  -> saves a score, keeping each person's best per speed
import { DurableObject } from "cloudflare:workers";
import page from "./index.html"; // the game itself

// Highest score that is possible on each speed: notes x 100 x 4 (streak) x 2 (special move)
const MAX = { Easy: 59 * 800, Normal: 106 * 800, Crazy: 167 * 800 };
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });

function check(b) {
  if (!b || typeof b.name !== "string" || !Object.hasOwn(MAX, b.level)) return null;
  const name = b.name.slice(0, 60).normalize("NFC").replace(/[\p{C}<>]/gu, "").replace(/\s+/g, " ").trim().slice(0, 14);
  const whole = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  if (!whole(b.score, MAX[b.level]) || b.score === 0 || b.score % 20) return null;
  if (!whole(b.stars, 5) || !whole(b.streak, 167)) return null;
  if (!/^[a-z0-9]{1,16}$/.test(b.dancer)) return null;
  return { name, level: b.level, score: b.score, stars: b.stars, streak: b.streak, dancer: b.dancer };
}

export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS scores (
      level TEXT, key TEXT, name TEXT, dancer TEXT, score INTEGER, stars INTEGER, streak INTEGER, at INTEGER,
      PRIMARY KEY (level, key))`);
    this.hits = new Map();
  }

  boards() {
    const out = {};
    for (const level of Object.keys(MAX))
      out[level] = this.sql.exec(
        "SELECT name, dancer, score, stars, streak FROM scores WHERE level = ? ORDER BY score DESC, at LIMIT 100", level).toArray();
    return out;
  }

  // At most 40 saves a minute from one internet connection, so a whole family on one wifi is fine
  allowed(ip) {
    const minute = Math.floor(Date.now() / 60000);
    if (this.minute !== minute) { this.minute = minute; this.hits.clear(); }
    const n = (this.hits.get(ip) || 0) + 1;
    this.hits.set(ip, n);
    return n <= 40;
  }

  save(s, ip) {
    if (!this.allowed(ip)) return null;
    this.sql.exec(`INSERT INTO scores VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (level, key) DO UPDATE SET name = excluded.name, dancer = excluded.dancer, score = excluded.score,
        stars = excluded.stars, streak = excluded.streak, at = excluded.at
      WHERE excluded.score > scores.score`,
      s.level, s.name.toLowerCase(), s.name, s.dancer, s.score, s.stars, s.streak, Date.now());
    return this.boards();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/index.html")
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    if (url.pathname !== "/api/scores") return json({ error: "Not found" }, 404);
    const board = env.BOARD.get(env.BOARD.idFromName("family"));
    if (request.method === "GET") return json({ boards: await board.boards() });
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return json({ error: "Wrong site" }, 403);
    const body = await request.text();
    let score = null;
    if (body.length < 1000) try { score = check(JSON.parse(body)); } catch {}
    if (!score) return json({ error: "That score could not be saved" }, 400);
    const boards = await board.save(score, request.headers.get("cf-connecting-ip") || "local");
    return boards ? json({ boards }) : json({ error: "Too many scores, wait a minute" }, 429);
  },
};
