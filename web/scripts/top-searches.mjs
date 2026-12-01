// Most searched words, from the D1 database that functions/api/search.ts writes to.
//
//   npm run searches -- [days=7] [limit=40]
//
// Uses your wrangler login (the same one `npm run deploy` uses). The database is named
// "etymodendron"; set D1_DATABASE to use another name.
import { execFileSync } from "node:child_process";

const [days = "7", limit = "40"] = process.argv.slice(2);
if (!/^\d+$/.test(days) || !/^\d+$/.test(limit)) {
  console.error("days and limit must be whole numbers");
  process.exit(1);
}
const db = process.env.D1_DATABASE ?? "etymodendron";

function sql(query) {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", db, "--remote", "--json", "--command", query], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return JSON.parse(out)[0].results;
}

const since = `day >= date('now', '-${Number(days) - 1} days')`;
const kinds = sql(`SELECT kind, SUM(n) AS n FROM searches WHERE ${since} GROUP BY kind ORDER BY n DESC`);
const words = sql(
  `SELECT word, kind, SUM(n) AS n FROM searches WHERE ${since} AND kind != 'miss'
   GROUP BY word, kind ORDER BY n DESC, word LIMIT ${limit}`,
);

const total = kinds.reduce((s, r) => s + r.n, 0);
console.log(`Searches in the last ${days} day${days === "1" ? "" : "s"}: ${total.toLocaleString()}`);
for (const r of kinds) console.log(`  ${r.kind.padEnd(9)} ${r.n.toLocaleString()}`);
console.log(`\nTop ${limit} words:`);
for (const r of words) console.log(`  ${String(r.n).padStart(6)}  ${r.word}${r.kind === "root" ? "" : `  (${r.kind})`}`);
