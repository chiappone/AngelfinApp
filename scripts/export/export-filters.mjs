#!/usr/bin/env node
// PLG-060 (#29) — export existing Angelfin app filters (filtersJson) to
// schema-v1 FilterDocument JSON files, one file per filter, into scripts/export/out/.
//
// Usage:
//   node scripts/export/export-filters.mjs [--out <dir>]
//
// DB: see scripts/export/README.md ("Database connection"). Jellyfin edition
// facts come from the app's own .env.local (JELLYFIN_BASE_URL/JELLYFIN_API_KEY)
// — used read-only, exactly like src/app/api/filters/[id]/deploy/route.ts.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  openDb, extractRawEntries, slugify, mapEntry, splitIntoChunks,
  validateSchemaV1, fetchJellyfinEdition, jellyfinConfig, MAX_SINGLE_INTERVAL_MS,
} from './lib/schema-v1.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const outDir = (() => {
  const argv = process.argv.slice(2)
  const i = argv.indexOf('--out')
  return i >= 0 ? path.resolve(argv[i + 1]) : path.join(scriptDir, 'out')
})()
const rejectedDir = path.join(outDir, 'rejected')

const { prisma, dbFile } = openDb()

function fail(filterRow, reason, failures) {
  failures.push({ appFilterId: filterRow.id, movie: filterRow.movie?.title ?? filterRow.movieId, label: filterRow.label, reason })
}

try {
  const filters = await prisma.filter.findMany({ include: { movie: true }, orderBy: { id: 'asc' } })
  fs.mkdirSync(outDir, { recursive: true })
  fs.mkdirSync(rejectedDir, { recursive: true })
  for (const f of fs.readdirSync(outDir)) {
    if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f))
  }
  for (const f of fs.readdirSync(rejectedDir)) {
    if (f.endsWith('.json')) fs.unlinkSync(path.join(rejectedDir, f))
  }

  const jf = jellyfinConfig()
  if (!jf.baseUrl || !jf.apiKey) {
    console.error('[export] Jellyfin not configured (.env.local) — edition runtime will fall back to wrapper/derived values')
  }
  const jfCache = new Map()

  const summary = {
    generatedAtUtc: new Date().toISOString(),
    dbFile,
    schemaVersion: 1,
    maxSingleIntervalMs: MAX_SINGLE_INTERVAL_MS,
    filtersTotal: filters.length,
    filtersExported: 0,
    filtersRejected: 0,
    filtersFailed: 0,
    entriesTotal: 0,
    entriesExported: 0,
    entriesDropped: 0,
    splitChunksCreated: 0,
    splitFilters: 0,
    files: [],
    failures: [],
  }

  for (const row of filters) {
    const base = {
      appFilterId: row.id,
      movie: row.movie?.title,
      label: row.label,
    }
    let parsed
    try {
      parsed = JSON.parse(row.filtersJson)
    } catch (e) {
      fail(row, `filtersJson is not valid JSON: ${e.message}`, summary.failures)
      summary.filtersFailed++
      continue
    }
    const { entries: rawEntries, wrapper } = extractRawEntries(parsed)
    if (!Array.isArray(rawEntries)) {
      fail(row, 'no entry array found (expected top-level array or .filters/.segments/.items)', summary.failures)
      summary.filtersFailed++
      continue
    }
    summary.entriesTotal += rawEntries.length

    // --- edition facts -----------------------------------------------------
    const jfEd = await fetchJellyfinEdition(jf, row.movie ?? {}, jfCache)
    let runtimeMs = null
    let runtimeSource = null
    if (Number.isFinite(wrapper.release?.runtimeMs) && wrapper.release.runtimeMs > 0) {
      runtimeMs = Math.round(wrapper.release.runtimeMs)
      runtimeSource = 'stored-release-runtimeMs'
    } else if (jfEd?.runtimeMs) {
      runtimeMs = jfEd.runtimeMs
      runtimeSource = 'jellyfin-RunTimeTicks'
    } else if (rawEntries.length > 0) {
      const maxEnd = rawEntries
        .filter((e) => Number.isFinite(e?.endMs))
        .reduce((m, e) => Math.max(m, e.endMs), 0)
      if (maxEnd > 0) {
        runtimeMs = Math.round(maxEnd)
        runtimeSource = 'derived-max-entry-endMs (lower bound — no Jellyfin/stored runtime)'
      }
    }
    if (!runtimeMs || runtimeMs <= 0) {
      fail(row, 'cannot determine edition.runtimeMs (no stored release runtime, no Jellyfin match, no entries)', summary.failures)
      summary.filtersFailed++
      continue
    }

    // --- entries: map -> split over-cap chunks -> sort -> drop over-runtime --
    // Split BEFORE sorting: a chunk boundary extends past the original start,
    // so splitting after sorting would put the second chunk out of order
    // relative to entries starting inside the original interval.
    const mapped = []
    const dropped = []
    const warnings = []
    let splitCount = 0
    for (const raw of rawEntries) {
      const r = mapEntry(raw)
      if (r.failure) dropped.push(r.failure)
      else {
        const { chunks, splitCount: n } = splitIntoChunks(r.entry)
        if (n > 0) splitCount += n
        mapped.push(...chunks)
        if (r.warning) warnings.push(r.warning)
      }
    }
    // stable sort by startMs (spec §3.2 requires ascending order)
    mapped.sort((a, b) => a.startMs - b.startMs)

    const finalEntries = []
    const overRuntime = []
    for (const e of mapped) {
      if (e.endMs > runtimeMs) {
        overRuntime.push(`entry ${e.label || e.subcategory || e.category}@${e.startMs}: endMs ${e.endMs} exceeds runtimeMs ${runtimeMs}`)
        continue
      }
      finalEntries.push(e)
    }
    if (splitCount > 0) summary.splitFilters++
    summary.splitChunksCreated += splitCount

    for (const w of warnings) summary.failures.push({ ...base, severity: 'warning', reason: w })
    for (const d of dropped) summary.failures.push({ ...base, severity: 'entry-dropped', reason: d })
    for (const o of overRuntime) summary.failures.push({ ...base, severity: 'entry-dropped', reason: o })
    summary.entriesDropped += dropped.length + overRuntime.length

    const counts = { mute: 0, skip: 0 }
    for (const e of finalEntries) counts[e.recommendedAction] = (counts[e.recommendedAction] ?? 0) + 1

    // --- document ----------------------------------------------------------
    // filterId: deploy-route convention (flt_<slug>[_<year>]) + app filter id
    // suffix so multiple app filters for the same movie never collide.
    const yearPart = row.movie?.year ? `_${row.movie.year}` : ''
    const filterId = `flt_${slugify(row.movie?.title ?? 'unknown')}${yearPart}_${row.id.slice(0, 8)}`
    const doc = {
      schemaVersion: 1,
      filterId,
      revisionId: null,
      revision: row.version ?? 1,
      work: {
        tmdbId: row.movie?.tmdbId ?? null,
        imdbId: row.movie?.imdbId ?? null,
        title: row.movie?.title ?? null,
        year: row.movie?.year ?? null,
        mediaType: row.movie?.mediaType || 'movie',
      },
      edition: {
        name: wrapper.release?.label || 'theatrical',
        runtimeMs,
        frameRate: jfEd?.frameRate ?? null,
        audioLanguage: jfEd?.audioLanguages?.[0] ?? null,
        // unknown-to-schema fields below are ignored by the plugin (spec §3.2);
        // kept so the revalidation script can check them against Jellyfin.
        subtitleLanguages: jfEd?.subtitleLanguages ?? [],
        runtimeSource,
        jellyfinItemId: jfEd?.jellyfinItemId ?? null,
      },
      // deploy-route coverage rule: categories present -> complete, misc always complete
      coverage: {
        language: finalEntries.some((e) => e.category === 'language') ? 'complete' : 'notAnalyzed',
        sexNudity: finalEntries.some((e) => e.category === 'sexNudity') ? 'complete' : 'notAnalyzed',
        violence: finalEntries.some((e) => e.category === 'violence') ? 'complete' : 'notAnalyzed',
        substances: finalEntries.some((e) => e.category === 'substances') ? 'complete' : 'notAnalyzed',
        misc: 'complete',
      },
      entries: finalEntries,
      meta: {
        label: row.label,
        description: row.description || '',
        counts,
      },
      exportNotes: {
        appFilterId: row.id,
        appVersion: row.version,
        appSource: row.source,
        isVerified: row.isVerified,
        exportedAtUtc: new Date().toISOString(),
        generator: 'plg060-export-filters.mjs',
        jellyfinMatchedName: jfEd?.matchedName ?? null,
        jellyfinTmdbMatched: jfEd?.tmdbMatched ?? false,
        entryWarnings: warnings,
      },
    }

    const { errors, warnings: capWarnings } = validateSchemaV1(doc)
    const destDir = errors.length === 0 ? outDir : rejectedDir
    const file = path.join(destDir, `${filterId}.json`)
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')

    summary.files.push({
      file: path.relative(scriptDir, file),
      filterId,
      appFilterId: row.id,
      status: errors.length === 0 ? 'exported' : 'rejected-fails-schema-v1-validation',
      entryCount: finalEntries.length,
      sourceEntryCount: rawEntries.length,
      splitChunks: splitCount,
      runtimeSource,
      validationErrors: errors,
      capWarnings,
    })
    for (const err of errors) summary.failures.push({ ...base, severity: 'validation', reason: err })
    for (const w of capWarnings) summary.failures.push({ ...base, severity: 'cap-warning', reason: w })
    if (errors.length === 0) summary.filtersExported++
    else summary.filtersRejected++
    summary.entriesExported += finalEntries.length
  }

  const summaryPath = path.join(outDir, 'export-summary.json')
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n')

  console.log('=== PLG-060 export summary ===')
  console.log(`db file:            ${dbFile}`)
  console.log(`filters in DB:      ${summary.filtersTotal}`)
  console.log(`filters exported:   ${summary.filtersExported}`)
  console.log(`filters rejected:   ${summary.filtersRejected} (fail schema-v1 validation; written to out/rejected/)`)
  console.log(`filters failed:     ${summary.filtersFailed} (no mappable document)`)
  console.log(`source entries:     ${summary.entriesTotal}`)
  console.log(`entries exported:   ${summary.entriesExported}`)
  console.log(`entries dropped:    ${summary.entriesDropped}`)
  console.log(`split chunks:       ${summary.splitChunksCreated} extra chunk(s) across ${summary.splitFilters} filter(s) (cap ${MAX_SINGLE_INTERVAL_MS}ms)`)
  console.log(`summary written to: ${path.relative(scriptDir, summaryPath)}`)
  if (summary.failures.length) {
    console.log(`failures/warnings (${summary.failures.length}):`)
    for (const f of summary.failures) console.log(`  [${f.severity}] ${f.appFilterId} (${f.movie} / ${f.label}): ${f.reason}`)
  }
} finally {
  await prisma.$disconnect()
}
