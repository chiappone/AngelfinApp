#!/usr/bin/env node
// PLG-060 (#29) — edition revalidation for exported schema-v1 documents.
//
// For every exported document in scripts/export/out/*.json this script:
//   1. re-checks the full schema-v1 validation rules on the ON-DISK json
//      (FilterLoader.cs equivalent: schemaVersion, sort order, 600s cap,
//      action/category enums, severity, caps, runtime bounds);
//   2. re-checks edition predicates (runtimeMs, frameRate, audioLanguage,
//      subtitleLanguages) against BOTH the source filter's stored edition
//      facts (wrapper `release.runtimeMs` when present) and a FRESH Jellyfin
//      lookup of the same movie;
//   3. re-derives the entry list from the source filtersJson and deep-compares
//      it with the exported entries (mapping, resolveAction language->mute,
//      sort order, 600s split bookkeeping).
//
// Usage: node scripts/export/revalidate-editions.mjs [--out <dir>]
// Exit code 0 = all documents revalidated clean; 1 = mismatches found.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  openDb, extractRawEntries, mapEntry, splitIntoChunks, validateSchemaV1,
  fetchJellyfinEdition, jellyfinConfig,
} from './lib/schema-v1.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const outDir = (() => {
  const argv = process.argv.slice(2)
  const i = argv.indexOf('--out')
  return i >= 0 ? path.resolve(argv[i + 1]) : path.join(scriptDir, 'out')
})()

const { prisma } = openDb()

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Re-derive the expected exported entry list from a source filtersJson row. */
function deriveExpectedEntries(row, runtimeMs) {
  const parsed = JSON.parse(row.filtersJson)
  const { entries: rawEntries } = extractRawEntries(parsed)
  if (!Array.isArray(rawEntries)) return { error: 'no entry array in source filtersJson' }
  const mapped = []
  for (const raw of rawEntries) {
    const r = mapEntry(raw)
    if (r.entry) {
      // split before sorting, matching the exporter's order
      const { chunks } = splitIntoChunks(r.entry)
      mapped.push(...chunks)
    }
  }
  mapped.sort((a, b) => a.startMs - b.startMs)
  const expected = []
  for (const e of mapped) {
    if (runtimeMs != null && e.endMs > runtimeMs) continue // same drop rule as export
    expected.push(e)
  }
  // count language actions on the FINAL expected list (after the same
  // over-runtime drops the exporter applied), so the comparison is apples-to-apples
  let languageResolvedMute = 0
  let languageExplicitSkip = 0
  for (const e of expected) {
    if (e.category !== 'language') continue
    if (e.recommendedAction === 'mute') languageResolvedMute++
    else if (e.recommendedAction === 'skip') languageExplicitSkip++ // only reachable via explicit source action
  }
  return { expected, sourceCount: rawEntries.length, languageResolvedMute, languageExplicitSkip }
}

try {
  const files = fs.readdirSync(outDir).filter((f) => f.endsWith('.json') && f !== 'export-summary.json' && f !== 'revalidation-summary.json')
  if (files.length === 0) {
    console.error(`No exported documents found in ${outDir} — run export-filters.mjs first.`)
    process.exit(1)
  }

  const jf = jellyfinConfig()
  const report = {
    revalidatedAtUtc: new Date().toISOString(),
    documentsChecked: 0,
    clean: 0,
    mismatched: 0,
    results: [],
  }
  let exitCode = 0

  for (const file of files) {
    const docPath = path.join(outDir, file)
    const doc = JSON.parse(fs.readFileSync(docPath, 'utf8'))
    const result = { file, filterId: doc.filterId, appFilterId: doc.exportNotes?.appFilterId, checks: [], ok: true }

    const check = (name, ok, detail) => {
      result.checks.push({ name, ok, detail: ok ? undefined : detail })
      if (!ok) result.ok = false
    }

    // 1. schema-v1 validation on the on-disk document
    const { errors, warnings } = validateSchemaV1(doc)
    check('schema-v1-validation', errors.length === 0, errors.join('; ') || 'document would be quarantined by FilterLoader')
    if (warnings.length) result.checks.push({ name: 'schema-v1-cap-warnings', ok: true, detail: warnings.join('; ') })

    // 2. edition predicates vs stored + fresh Jellyfin facts
    const row = doc.exportNotes?.appFilterId ? await prisma.filter.findUnique({ where: { id: doc.exportNotes.appFilterId }, include: { movie: true } }) : null
    check('source-filter-found', !!row, `no Filter row with id ${doc.exportNotes?.appFilterId}`)
    if (row) {
      const parsedSource = JSON.parse(row.filtersJson)
      const { wrapper } = extractRawEntries(parsedSource)
      const storedRuntime = wrapper.release?.runtimeMs
      if (Number.isFinite(storedRuntime) && storedRuntime > 0) {
        check(
          'edition.runtimeMs-vs-stored-release',
          doc.edition.runtimeMs === Math.round(storedRuntime),
          `doc ${doc.edition.runtimeMs} != stored release.runtimeMs ${storedRuntime}`,
        )
        if (wrapper.release?.label) {
          check('edition.name-vs-stored-release', doc.edition.name === wrapper.release.label, `doc '${doc.edition.name}' != stored release.label '${wrapper.release.label}'`)
        }
      } else {
        result.checks.push({ name: 'edition.runtimeMs-vs-stored-release', ok: true, detail: 'no stored release runtime in source filter (n/a)' })
      }

      const jfEd = await fetchJellyfinEdition(jf, row.movie ?? {})
      if (jfEd) {
        check('edition.runtimeMs-vs-jellyfin', doc.edition.runtimeMs === jfEd.runtimeMs, `doc ${doc.edition.runtimeMs} != Jellyfin ${jfEd.runtimeMs} (${jfEd.matchedName})`)
        if (doc.edition.frameRate != null && jfEd.frameRate != null) {
          check('edition.frameRate-vs-jellyfin', Math.abs(doc.edition.frameRate - jfEd.frameRate) < 0.001, `doc ${doc.edition.frameRate} != Jellyfin ${jfEd.frameRate}`)
        }
        if (doc.edition.audioLanguage != null) {
          check(
            'edition.audioLanguage-vs-jellyfin',
            jfEd.audioLanguages.includes(doc.edition.audioLanguage),
            `doc audioLanguage '${doc.edition.audioLanguage}' not among Jellyfin audio tracks [${jfEd.audioLanguages.join(', ')}]`,
          )
        }
        check(
          'edition.subtitleLanguages-vs-jellyfin',
          deepEqual(doc.edition.subtitleLanguages ?? [], jfEd.subtitleLanguages),
          `doc [${(doc.edition.subtitleLanguages ?? []).join(',')}] != Jellyfin [${jfEd.subtitleLanguages.join(',')}]`,
        )
        check('work.tmdbId-vs-jellyfin', jfEd.tmdbMatched === true, `Jellyfin match '${jfEd.matchedName}' was NOT a TMDB-id match — verify the edition belongs to the same work`)
      } else {
        result.checks.push({ name: 'edition-vs-jellyfin', ok: true, detail: 'Jellyfin unreachable/not configured — edition re-check skipped (not a mismatch)' })
      }

      // 3. entry integrity vs source (mapping, order, split bookkeeping)
      const derived = deriveExpectedEntries(row, doc.edition.runtimeMs)
      if (derived.error) {
        check('entries-vs-source', false, derived.error)
      } else {
        check(
          'entries-vs-source',
          deepEqual(derived.expected, doc.entries),
          `re-derived ${derived.expected.length} entries (from ${derived.sourceCount} source entries) do not match exported ${doc.entries.length} entries`,
        )
        // resolveAction preservation: the number of language entries whose
        // resolved action is mute (category default or explicit) in the source
        // must survive intact in the document; language->skip may only come
        // from an explicit source action=skip.
        const docLangMute = doc.entries.filter((e) => e.category === 'language' && e.recommendedAction === 'mute').length
        const docLangSkip = doc.entries.filter((e) => e.category === 'language' && e.recommendedAction === 'skip').length
        check(
          'resolveAction-language-default-preserved',
          docLangMute === derived.languageResolvedMute && docLangSkip === derived.languageExplicitSkip,
          `doc language mute/skip = ${docLangMute}/${docLangSkip} but source resolves to ${derived.languageResolvedMute}/${derived.languageExplicitSkip}`,
        )
      }
    }

    report.documentsChecked++
    if (result.ok) report.clean++
    else {
      report.mismatched++
      exitCode = 1
    }
    report.results.push(result)

    const failed = result.checks.filter((c) => !c.ok)
    console.log(`${result.ok ? 'OK      ' : 'MISMATCH'} ${file} (${doc.entries.length} entries)`)
    for (const c of failed) console.log(`          ✗ ${c.name}: ${c.detail}`)
  }

  const reportPath = path.join(outDir, 'revalidation-summary.json')
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  console.log('=== PLG-060 edition revalidation summary ===')
  console.log(`documents checked: ${report.documentsChecked}`)
  console.log(`clean:             ${report.clean}`)
  console.log(`mismatched:        ${report.mismatched}`)
  console.log(`report written to: ${path.relative(scriptDir, reportPath)}`)
  process.exitCode = exitCode
} finally {
  await prisma.$disconnect()
}
