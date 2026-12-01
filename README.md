# Etymodendron

**See where English words come from, as a tree.** Etymodendron traces English words back to their
Proto-Indo-European (PIE) roots using the full English Wiktionary, and draws each root as an
interactive radial tree. *Father*, *paternal* and *patriot* turn out to be one family that reached
English by three routes: Germanic, Latin and Greek.

**Live site:** [etymodendron.pages.dev](https://etymodendron.pages.dev)

![The *ph₂tḗr ("father") tree, with the routes of its surprising cognates highlighted](docs/images/cognates-highlight.jpg)

| | |
|---|---|
| **Input** | The English Wiktionary extract from [kaikki.org](https://kaikki.org): 3.1 GB gzipped, 11.1M entries |
| **Output** | 248,540 English words linked to 4,825 PIE roots and words, plus a reason for every word that isn't |
| **Stack** | Python (multiprocessing), TypeScript, D3.js, Vite, dbt, duckdb / BigQuery, GitHub Actions, Cloudflare Pages |
| **Tests** | 34 pytest tests (parser, graph, warehouse with two synthetic dumps through `dbt build`), TypeScript typecheck, CI on every push |

---

## What it does

- **Search any English word** and land on the tree of its PIE root. Words with no PIE root are
  searchable too: the site says why (one of 8 reasons) and where the traced history stops.
- **Read the tree.** The root sits at the center, older stages on the inner rings, modern English on
  the outer ring. Line color shows the branch a word came through, dashed lines mark steps
  Wiktionary hedges ("possibly", "perhaps"), and gray lines mark words Wiktionary links to a root
  without stating the route.
- **Click a word** for its full ancestry chain, link types, gloss and the source text behind any
  uncertain step. **Click an older form** to re-center on it.
- **Surprising cognates:** the panel picks words from the same root that arrived by different
  routes and highlights them side by side.
- **Share any view:** the root, centered node and selected word live in the URL hash.
- **Works on phones:** the details panel becomes a draggable bottom sheet.

| Word detail | Phone |
|---|---|
| ![Ancestry of "patriot": PIE → Ancient Greek → Latin → Middle French → English](docs/images/word-ancestry.jpg) | ![The tree on a phone, with the bottom sheet](docs/images/mobile.jpg) |

## Architecture

```mermaid
flowchart LR
  subgraph v1["v1: build the site (Python)"]
    D[download<br/>3.1 GB dump] --> X[extract<br/>parallel parse] --> G[graph<br/>trace to PIE] --> J[site JSON<br/>4,825 root files]
  end
  J --> W[web app<br/>TypeScript + D3] --> CF[Cloudflare Pages]
  subgraph v2["v2: keep history (warehouse)"]
    L[loader<br/>etl.warehouse] --> R[raw tables<br/>by dump_id] --> S[dbt staging] --> SN[SCD2 snapshots] --> M[marts]
    M --> T{data tests}
  end
  X -. sections .-> L
  J -. word roots .-> L
  T -- pass --> CF
```

- **v1** turns one Wiktionary dump into static JSON: one file per PIE root plus a search index.
  The site is fully static, with no server or database.
- **v2** loads every dump into a warehouse, and dbt snapshots record how each etymology and each
  word's roots change from one dump to the next. Data tests act as a guard: a parsing regression
  (coverage drops, section count jumps) fails the run before anything is deployed.
- The same dbt project runs on **duckdb** locally and in CI, and on **BigQuery** in the weekly
  GitHub Actions job.

## Repository layout

```text
etl/            Python pipeline
  download.py     resumable download, MANIFEST.json with sha256
  extract.py      stream the .gz, parse etymology templates in a process pool
  templates.py    Wiktionary template → ancestry edges, hedge detection
  graph.py        resolve links, disambiguate homographs, trace every English section to PIE
  export.py       root files, search index, unrooted search shards
  report.py       validation_report.md
  warehouse.py    loader for duckdb and BigQuery
warehouse/      dbt project: staging → snapshots (SCD2) → marts, data tests
web/            Vite + TypeScript + D3 static site
tests/          pytest: parser and graph cases, warehouse end to end
.github/        CI (every push) and the weekly dump job
docs/           setup guide and screenshots
```

## Quick start

Requirements: Python 3.12, Node 22, about 6 GB of free memory for the full build.

```bash
# 1. Build the data (about 3 GB download)
python3 -m etl.download        # → data/raw/, resumable, with a sha256 manifest
python3 -m etl.extract         # → data/work/ (parallel; --limit 300000 for a quick sample)
python3 -m etl.run             # → data/out/ + validation_report.md

# 2. Run the site
cd web && npm install
npm run dev                    # copies ../data/out into public/data, serves on :5173
```

Tests:

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-warehouse.txt
.venv/bin/python -m pytest tests
cd web && npm run typecheck
```

## How ancestry is read

The pipeline follows a strict rule: **never invent a link.** When Wiktionary is ambiguous, the
word is listed as unrooted with a reason instead of guessed.

| Source | Edges | Trust |
|---|---|---|
| `{{etymon}}` (and its `{{ety}}` shortcut) | explicit child → parent, with ids and `<unc>` | used everywhere |
| `inh` / `bor` / `der` / `af` … on a page | that page's word → each source | used everywhere |
| order of those templates in the prose ("from A, from B") | A → B (`via: "sequence"`) | used **only** when tracing from the page that states it; `confirmed` if B's own page agrees |
| `{{root}}` | the end of the entry's own stated chain → PIE root (straight to the word if no chain is stated) | page-local, like prose order |
| `cog`, `m`, `doublet`, surface analyses, "influenced by" | none | never ancestry |

- **Uncertainty:** an edge is `uncertain` when the template says so or the sentence before it
  hedges ("possibly", "perhaps", "?", "A or B", "an alternative derivation"…); `evidence` quotes
  the text.
- **Homographs:** a link into a page with several etymologies is followed only if an `{{etymon}}`
  id, a single section, or agreement between all sections decides it. Otherwise the word is
  unrooted with reason `ambiguous_homograph`.
- **Best path:** when a word reaches a root by several paths, the tracer prefers the fewest
  uncertain steps, then the most detailed chain, then the fewest unconfirmed prose-order steps.

## Output (`data/out/`)

- `roots/<slug>.json`: one per PIE node that is a root (`*bʰer-`) or a PIE word with no certain
  parent root (`*ph₂tḗr`). `tree` runs PIE → … → English; each node's `edge` describes its link
  to the node above. `parents` lists PIE nodes above this one.
- `index.json`: `words[word] = [[root index, etymology number, flags]]`; flags 1 = uncertain step,
  2 = path goes through an affix, 4 = linked straight to the root (no route stated).
- `unrooted/<letter>.json`: words with no PIE root, the reason and where the history stops, in 27
  per-letter shards so search fetches only what the typed prefix needs.
- `languages.json`, `unrooted.json`, `validation_report.md` (coverage, words per root, graph health,
  sample trees).

## Warehouse: history across dumps (`warehouse/`)

kaikki.org republishes the extract regularly. Each dump is loaded into a warehouse and dbt tracks
how etymologies, and the roots the site shows, change between dumps.

- **Raw tables** (`etl/warehouse.py`), partitioned by `dump_id` (the dump's Last-Modified date):
  `raw_dumps`, `raw_sections` (3.47M rows, one per lang/word/pos/etymology, with a hash of the
  parsed edges), `raw_word_roots` and `raw_unrooted`. Reloading a dump replaces its partition; only
  the newest 3 dumps stay raw (`--keep`), since the snapshots hold the history.
- **Snapshots** (dbt `check` strategy, SCD Type 2): `snap_sections` versions a section only when its
  `edges_hash` changes, so prose edits that change no ancestry are not changes; `snap_word_status`
  versions a word's set of roots. A section that disappears is closed (`hard_deletes: invalidate`).
- **Marts** (incremental, one partition per dump): `fct_dump_summary` (coverage per dump, with
  deltas), `fct_section_changes` (added / removed / edited / renumbered, matched by content first so
  an etymology inserted at the top of a page isn't counted as every section edited), and
  `fct_word_root_changes` (gained_root / lost_root / roots_changed / added_word / removed_word).
- **Data tests:** unique and not-null keys, accepted values, at most one open snapshot version per
  key, and two regression guards: the section count moves more than 5% between dumps, or coverage
  drops more than 1 point (`vars` in `dbt_project.yml`).

Locally, with duckdb (free, no account):

```bash
.venv/bin/python -m etl.warehouse load --backend duckdb     # → data/warehouse.duckdb
cd warehouse && ../.venv/bin/dbt build --profiles-dir .
```

On BigQuery: `--backend bigquery` for the loader and `DBT_TARGET=prod GCP_PROJECT=<project>` for
dbt, with Application Default Credentials. Full walkthrough: [`docs/SETUP.md`](docs/SETUP.md).

## CI and deployment

- **CI** (`.github/workflows/ci.yml`, every push and pull request): pytest, including two synthetic
  dumps through the loader and a full `dbt build` on duckdb; `dbt parse` against the BigQuery
  target; TypeScript typecheck.
- **Weekly** (`.github/workflows/weekly.yml`, Mondays): if kaikki.org has a new dump, run the
  pipeline, load BigQuery, `dbt build`, and deploy the site. A failing data test stops the run
  before the deploy. GitHub signs in to Google with Workload Identity Federation (short-lived
  tokens, no key file).
- **Manual deploy:** `cd web && npm run deploy` builds, checks the output against Cloudflare
  Pages' limits (20,000 files, 25 MB per file), and uploads. `web/public/_headers` makes hashed
  bundles immutable and lets data files refresh within an hour.

## Analytics

Privacy-friendly, no cookies:

- **Visits:** Cloudflare Web Analytics. Turn it on once in the Cloudflare dashboard: Workers &
  Pages → `etymodendron` → Metrics → Web Analytics → Enable. Cloudflare adds its script to the
  site on the next deploy.
- **Searches:** `web/functions/api/search.ts`, a Pages Function, counts each search in a D1
  database: one row per day, word and kind of result (`root`, `choose`, `unrooted`, `miss`) with a
  running count. No IP, user agent or identifier is stored, and a search with no match is counted
  without its text. The table is created on first use. Set it up once:
  1. Storage & databases → D1 → Create database, named `etymodendron`.
  2. Workers & Pages → `etymodendron` → Settings → Bindings → Add → D1 database: variable name
     `DB`, database `etymodendron`. Then redeploy.

  Until the binding exists the function accepts requests and keeps nothing.
- **Reading the counts:** `cd web && npm run searches -- 7` prints the last 7 days by kind and
  the top words, using your `wrangler` login. Rows are kept until you delete them, for example
  `npx wrangler d1 execute etymodendron --remote --command "DELETE FROM searches WHERE day < date('now', '-180 days')"`.

## Project status

- **Live:** the pipeline, the site and its deploys. The site currently shows the dump of
  30 October 2026.
- **Tested, not yet running in the cloud:** the warehouse runs end to end on duckdb (locally on
  the real dump, and in CI on two synthetic dumps). The weekly BigQuery job is written and its
  BigQuery target parses in CI, but the GCP project and GitHub secrets from
  [`docs/SETUP.md`](docs/SETUP.md) are not configured yet, so its scheduled runs stop at the
  Google sign-in step.

## License

No license has been chosen for the code yet. The generated data is derived from Wiktionary and is CC BY-SA 4.0; see
[`DATA_LICENSE.md`](DATA_LICENSE.md). Etymologies come from the English Wiktionary and its
contributors, extracted by kaikki.org.
