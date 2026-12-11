# PLG-060 — App filter export → schema v1

Exports every `Filter.filtersJson` row from the Angelfin app database into
schema-v1 `FilterDocument` JSON files (one file per filter, one **entry array**
per document) that the Jellyfin plugin can load without being quarantined by
`FilterLoader`. Plus an edition **revalidation** script that re-checks each
exported document against the source filter and a fresh Jellyfin lookup.

Contract sources (READ-ONLY reference, plugin repo):
`src/AngelFin.Plugin/Filters/FilterDocument.cs` (document shape) and
`Filters/FilterLoader.cs` (validation: `schemaVersion == 1`, `filterId`
required, `edition.runtimeMs > 0`, per-entry `0 <= startMs < endMs <=
runtimeMs`, single interval ≤ 600 000 ms, action ∈ {mute, skip}, category ∈
{language, sexNudity, violence, substances, misc}, severity 1–5, entries sorted
ascending by `startMs`, cumulative skip/mute caps). A single violation
quarantines the whole document, so the exporter splits over-cap intervals into
consecutive ≤600 s chunks up front.

## Run

```bash
cd AngelFinApp

# 1. export (writes scripts/export/out/<filterId>.json + out/export-summary.json)
node scripts/export/export-filters.mjs

# 2. revalidate editions (writes out/revalidation-summary.json, exit 1 on mismatch)
node scripts/export/revalidate-editions.mjs
```

No build step — plain Node (>=18) ESM scripts using the app's installed
`@prisma/client`.

## Database connection (assumptions)

**The app's database is SQLite, not Postgres.** The task brief said "live
Postgres DB", but the app's own connection config is authoritative and says
otherwise: `prisma/schema.prisma` declares

```prisma
datasource db {
  provider = "sqlite"
  url      = "file:./angelfin.db"   # literal — no env interpolation
}
```

There is no `DATABASE_URL` in `.env.local` and the running `angelfin` Docker
container has none either; it mounts a volume at `/app/prisma` holding the live
`angelfin.db`. This script therefore reads **whatever file the app's schema
points at**, resolved in this order:

1. `ANGELFIN_EXPORT_DB` env var — explicit path or `file:` URL (use this to
   point at a fresh copy of the container's live DB, e.g.
   `docker cp angelfin:/app/prisma/angelfin.db /tmp/live-angelfin.db` then
   `ANGELFIN_EXPORT_DB=/tmp/live-angelfin.db node scripts/export/export-filters.mjs`);
2. `DATABASE_URL` if set (honoured only if it is a `file:` URL);
3. default `<repo>/prisma/angelfin.db`.

The database is opened **read-only in intent** (only `findMany`/`findUnique`
queries) via the app's own `@prisma/client`, so the export cannot diverge from
the app's data model.

## Edition facts

The stored `filtersJson` does **not** carry a runtime; `edition.runtimeMs` is
mandatory and must be `> 0` or the plugin quarantines the document.
`edition.runtimeMs` / `frameRate` / `audioLanguage` / `subtitleLanguages` are
resolved in this order:

1. `release.runtimeMs` stored inside the source `filtersJson` wrapper, when
   present (`runtimeSource: "stored-release-runtimeMs"`);
2. a read-only Jellyfin lookup of the same movie — title search like
   `src/app/api/filters/[id]/deploy/route.ts`, disambiguated by
   `ProviderIds.Tmdb == movie.tmdbId`, then title+year
   (`runtimeSource: "jellyfin-RunTimeTicks"`); Jellyfin credentials come from
   the app's `.env.local` (`JELLYFIN_BASE_URL`, `JELLYFIN_API_KEY`) or the
   environment — never printed, never written into output;
3. fallback: the maximum entry `endMs` (`runtimeSource: "derived-max-entry-endMs"`,
   flagged — a lower bound, not the true runtime). If none of the three
   produces a runtime, the filter is reported as failed and no document is
   written.

Fields unknown to schema v1 (`edition.subtitleLanguages`, `edition.runtimeSource`,
`edition.jellyfinItemId`, top-level `exportNotes`) are written for traceability;
the plugin ignores unknown optional fields on deserialize (spec §3.2).

## Mapping rules (preserved from app source)

- **Actions**: entries carry an explicit `action` (`mute`/`skip`); the exporter
  applies `resolveAction(category, requested)` exactly as
  `src/lib/filter-actions.ts` does — an explicit action always wins, otherwise
  the category default applies (**language → mute** is the default that must
  not be lost).
- **filterId**: `flt_<slugified-title>[_<year>]_<first-8-of-app-filter-id>` —
  the deploy-route convention plus a unique suffix so multiple app filters for
  the same movie never collide.
- **provenance.source**: `sweep` when the entry id starts with `sweep`/`vision`,
  else `llm` (same rule as the deploy route).
- **coverage**: categories present among entries → `complete`, else
  `notAnalyzed`; `misc` always `complete` (deploy-route rule).
- **severity**: rounded, clamped into 1–5 (clamping recorded as a warning);
  missing → 3.
- **sorting/splitting**: entries stably sorted ascending by `startMs`; any
  interval > 600 000 ms is split into consecutive ≤600 000 ms chunks
  (chunk count recorded in the summary).
- Entries that cannot be mapped (missing/invalid `startMs`/`endMs`, `endMs <=
  startMs`, `endMs` beyond the edition runtime) are **dropped and listed** in
  the summary — nothing is fabricated.

## Output

- `out/<filterId>.json` — one schema-v1 document per filter (valid ones only)
- `out/rejected/<filterId>.json` — documents that map but still fail
  schema-v1 validation (e.g. a cumulative-skip hard-cap violation); the plugin
  would quarantine these, so they are kept out of the main directory
- `out/export-summary.json` — filters exported/rejected/failed, entry counts,
  split-chunk counts, per-filter failures/warnings
- `out/revalidation-summary.json` — per-document revalidation results

## Revalidation checks (`revalidate-editions.mjs`)

Per exported document, re-read from disk:

1. full `FilterLoader`-equivalent validation of the on-disk JSON;
2. `edition.runtimeMs` / `edition.name` vs the source filter's stored
   `release.*` wrapper (when present);
3. `edition.runtimeMs` / `frameRate` / `audioLanguage` /
   `subtitleLanguages` vs a **fresh** Jellyfin lookup, plus a flag if the
   Jellyfin item was not a TMDB-id match;
4. entries re-derived from the source `filtersJson` and deep-compared with the
   exported document (mapping, sort order, 600 s split bookkeeping), with an
   explicit count check that the **language → mute** default survived intact
   and `language → skip` only occurs on explicit source actions.

Exit code is 1 if any check fails.
