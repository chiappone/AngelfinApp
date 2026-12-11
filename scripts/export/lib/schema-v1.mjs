// Shared helpers for the PLG-060 filter export: DB access, source parsing,
// schema-v1 mapping, FilterLoader-equivalent validation, and a minimal
// read-only Jellyfin client for edition facts (runtimeMs / frameRate /
// audio+subtitle languages).
//
// Schema-v1 source of truth (READ-ONLY reference, plugin repo):
//   angelfin-plugin/src/AngelFin.Plugin/Filters/FilterDocument.cs
//   angelfin-plugin/src/AngelFin.Plugin/Filters/FilterLoader.cs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { resolveAction } from './filter-actions.mjs'

const require = createRequire(import.meta.url)

// ---------------------------------------------------------------------------
// Validation rules (FilterLoader.cs equivalent)
// ---------------------------------------------------------------------------

export const MAX_SINGLE_INTERVAL_MS = 600_000 // FilterLoadOptions.MaxSingleIntervalMs
export const SKIP_CAP_HARD = 0.30
export const SKIP_CAP_WARNING = 0.15
export const MUTE_CAP_HARD = 0.30
export const KNOWN_ACTIONS = ['mute', 'skip']
export const KNOWN_CATEGORIES = ['language', 'sexNudity', 'violence', 'substances', 'misc']

/**
 * FilterLoader.Validate equivalent. Returns { errors, warnings } where errors
 * would cause the plugin to quarantine the WHOLE document.
 */
export function validateSchemaV1(doc, opts = {}) {
  const maxInterval = opts.maxSingleIntervalMs ?? MAX_SINGLE_INTERVAL_MS
  const errors = []
  const warnings = []

  if (doc.schemaVersion !== 1) {
    errors.push(`Unsupported schemaVersion ${doc.schemaVersion} (only major version 1 is supported)`)
    return { errors, warnings } // loader returns early here
  }
  if (typeof doc.filterId !== 'string' || doc.filterId.trim() === '') {
    errors.push('filterId is required')
  }
  const runtime = doc?.edition?.runtimeMs
  if (!Number.isFinite(runtime) || runtime <= 0) {
    errors.push('edition.runtimeMs must be > 0')
    return { errors, warnings }
  }

  const entries = Array.isArray(doc.entries) ? doc.entries : []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    const idx = `entries[${i}]`
    if (e.startMs < 0) errors.push(`${idx}: startMs ${e.startMs} < 0 (forward-only timeline)`)
    if (e.endMs <= e.startMs) errors.push(`${idx}: endMs ${e.endMs} must be > startMs ${e.startMs}`)
    if (e.endMs > runtime) errors.push(`${idx}: endMs ${e.endMs} exceeds edition runtimeMs ${runtime}`)
    const duration = e.endMs - e.startMs
    if (duration > maxInterval) errors.push(`${idx}: single interval ${duration}ms exceeds cap ${maxInterval}ms`)
    if (!KNOWN_ACTIONS.some((a) => a.toLowerCase() === String(e.recommendedAction).toLowerCase())) {
      errors.push(`${idx}: unknown recommendedAction '${e.recommendedAction}'`)
    }
    if (!KNOWN_CATEGORIES.some((c) => c.toLowerCase() === String(e.category).toLowerCase())) {
      errors.push(`${idx}: unknown category '${e.category}'`)
    }
    if (!Number.isInteger(e.severity) || e.severity < 1 || e.severity > 5) {
      errors.push(`${idx}: severity ${e.severity} outside 1-5`)
    }
    if (e.provenance?.confidence != null && (e.provenance.confidence < 0 || e.provenance.confidence > 1)) {
      errors.push(`${idx}: provenance.confidence outside 0-1`)
    }
    if (i > 0 && e.startMs < entries[i - 1].startMs) {
      errors.push(`${idx}: entries not sorted by startMs (${e.startMs} < ${entries[i - 1].startMs})`)
    }
  }

  const sumFor = (action) =>
    entries
      .filter((e) => String(e.recommendedAction).toLowerCase() === action)
      .reduce((acc, e) => acc + Math.max(0, e.endMs - e.startMs), 0)
  const skipFraction = sumFor('skip') / runtime
  const muteFraction = sumFor('mute') / runtime
  if (skipFraction > SKIP_CAP_HARD) {
    errors.push(`cumulative skip coverage ${(skipFraction * 100).toFixed(1)}% exceeds hard cap 30% of runtime`)
  } else if (skipFraction > SKIP_CAP_WARNING) {
    warnings.push(`cumulative skip coverage ${(skipFraction * 100).toFixed(1)}% exceeds warning threshold 15% of runtime`)
  }
  if (muteFraction > MUTE_CAP_HARD) {
    errors.push(`cumulative mute coverage ${(muteFraction * 100).toFixed(1)}% exceeds hard cap 30% of runtime`)
  }

  return { errors, warnings }
}

// ---------------------------------------------------------------------------
// Source filtersJson parsing (stored app shape)
// ---------------------------------------------------------------------------

/**
 * Extract raw entries from the stored app shape. Mirrors the key fallback in
 * src/app/api/filters/[id]/deploy/route.ts and src/lib/mute-watcher.ts:
 * top-level array, or .filters / .segments / .items.
 */
export function extractRawEntries(parsed) {
  if (Array.isArray(parsed)) return { entries: parsed, wrapper: {} }
  if (parsed && typeof parsed === 'object') {
    const arr = parsed.filters || parsed.segments || parsed.items || null
    if (Array.isArray(arr)) return { entries: arr, wrapper: parsed }
    return { entries: null, wrapper: parsed }
  }
  return { entries: null, wrapper: {} }
}

/** deploy-route slugify (src/app/api/filters/[id]/deploy/route.ts). */
export function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'movie'
}

/**
 * Map one raw app entry to a schema-v1 FilterEntry. Returns
 * { entry?, failure?, warning? } — never fabricates values: entries with
 * unusable startMs/endMs are reported as failures, not defaulted.
 */
export function mapEntry(raw) {
  if (!raw || typeof raw !== 'object') {
    return { failure: 'entry is not an object' }
  }
  const startMs = Number.isFinite(raw.startMs) ? Math.round(raw.startMs) : NaN
  const endMs = Number.isFinite(raw.endMs) ? Math.round(raw.endMs) : NaN
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { failure: `entry ${JSON.stringify(raw.id ?? '?')}: startMs/endMs missing or non-numeric` }
  }
  if (startMs < 0) return { failure: `entry ${raw.id ?? '?'}: startMs ${startMs} < 0` }
  if (endMs <= startMs) return { failure: `entry ${raw.id ?? '?'}: endMs ${endMs} <= startMs ${startMs}` }

  const category = typeof raw.category === 'string' && raw.category ? raw.category : 'misc'
  const warning = []
  const knownCategory = KNOWN_CATEGORIES.find((c) => c.toLowerCase() === category.toLowerCase())
  if (!knownCategory) {
    warning.push(`entry ${raw.id ?? '?'}: unknown category '${category}' -> 'misc'`)
  }
  // keep the source's original casing when the category is known
  // (FilterLoader compares OrdinalIgnoreCase, so 'sexNudity' passes as-is)
  const mappedCategory = knownCategory ?? 'misc'

  // resolveAction mapping preserved (language -> mute default); explicit
  // action always wins, exactly like src/lib/filter-actions.ts.
  const requested = raw.action ?? raw.recommendedAction
  const recommendedAction = resolveAction(mappedCategory, requested)

  let severity = Math.round(Number.isFinite(raw.severity) ? raw.severity : 3)
  if (severity < 1 || severity > 5) {
    warning.push(`entry ${raw.id ?? '?'}: severity ${severity} outside 1-5 -> clamped`)
    severity = Math.min(5, Math.max(1, severity))
  }

  const id = String(raw.id ?? '')
  const source = id.startsWith('sweep') || id.startsWith('vision') ? 'sweep' : 'llm' // deploy-route provenance rule
  const label = String(raw.label ?? '').replace(/^\[REVIEW\]\s*/, '')

  const entry = {
    startMs,
    endMs,
    recommendedAction,
    category: mappedCategory,
    subcategory: typeof raw.subcategory === 'string' ? raw.subcategory : '',
    severity,
    label,
    provenance: { source },
  }
  return { entry, warning: warning.length ? warning.join('; ') : undefined }
}

/**
 * Split any interval longer than MaxSingleIntervalMs into consecutive
 * sub-cap chunks (600_000ms chunks; a final shorter remainder is allowed).
 * Returns { chunks, splitCount } where splitCount is the number of extra
 * chunks created beyond the original single entry.
 */
export function splitIntoChunks(entry, maxMs = MAX_SINGLE_INTERVAL_MS) {
  const duration = entry.endMs - entry.startMs
  if (duration <= maxMs) return { chunks: [entry], splitCount: 0 }
  const chunks = []
  let s = entry.startMs
  while (entry.endMs - s > maxMs) {
    chunks.push({ ...entry, startMs: s, endMs: s + maxMs })
    s += maxMs
  }
  chunks.push({ ...entry, startMs: s, endMs: entry.endMs })
  return { chunks, splitCount: chunks.length - 1 }
}

// ---------------------------------------------------------------------------
// DB access (app's existing connection config)
// ---------------------------------------------------------------------------

// this file lives at <repo>/scripts/export/lib/schema-v1.mjs
export const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..')

/**
 * Resolve the SQLite database file the app actually uses.
 * prisma/schema.prisma declares `provider = "sqlite"` with the literal URL
 * `file:./angelfin.db` (no env interpolation), so there is no DATABASE_URL
 * in play. Resolution order:
 *   1. ANGELFIN_EXPORT_DB env var (explicit path or file: URL)
 *   2. file: URL in DATABASE_URL, if someone sets one
 *   3. <repo>/prisma/angelfin.db (the schema.prisma default)
 */
export function resolveDbFile() {
  const candidates = [process.env.ANGELFIN_EXPORT_DB, process.env.DATABASE_URL]
  for (const c of candidates) {
    if (!c) continue
    const p = c.startsWith('file:') ? c.slice('file:'.length) : c
    if (p) return path.resolve(p)
  }
  return path.join(REPO_ROOT, 'prisma', 'angelfin.db')
}

export function openDb() {
  const dbFile = resolveDbFile()
  if (!fs.existsSync(dbFile)) {
    throw new Error(`DB file not found at ${dbFile} — set ANGELFIN_EXPORT_DB (see README.md)`)
  }
  const { PrismaClient } = require('@prisma/client')
  const prisma = new PrismaClient({
    datasources: { db: { url: `file:${dbFile}` } },
    log: [],
  })
  return { prisma, dbFile }
}

// ---------------------------------------------------------------------------
// Jellyfin edition facts (read-only; same API the deploy route uses)
// ---------------------------------------------------------------------------

/** Parse KEY=VALUE pairs from the app's .env.local (never prints values). */
export function loadAppEnv() {
  const envPath = path.join(REPO_ROOT, '.env.local')
  const out = {}
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
      if (m && !(m[1] in process.env)) out[m[1]] = m[2].trim()
    }
  }
  return out
}

export function jellyfinConfig() {
  const env = loadAppEnv()
  const baseUrl = process.env.JELLYFIN_BASE_URL || env.JELLYFIN_BASE_URL || null
  const apiKey = process.env.JELLYFIN_API_KEY || env.JELLYFIN_API_KEY || null
  return { baseUrl, apiKey }
}

/**
 * Look up a movie's edition facts on Jellyfin. Matching mirrors the deploy
 * route (title search) but picks the item whose ProviderIds.Tmdb matches the
 * movie's tmdbId first, then title+year, then first result. Returns null when
 * Jellyfin is unreachable or nothing matches.
 */
export async function fetchJellyfinEdition({ baseUrl, apiKey }, movie, cache = new Map()) {
  if (!baseUrl || !apiKey) return null
  const cacheKey = `${movie.tmdbId ?? ''}|${movie.title}|${movie.year ?? ''}`
  if (cache.has(cacheKey)) return cache.get(cacheKey)
  const url =
    `${baseUrl.replace(/\/+$/, '')}/Items?searchTerm=${encodeURIComponent(movie.title)}` +
    `&Recursive=true&IncludeItemTypes=Movie&Limit=20&Fields=MediaStreams,RunTimeTicks,ProviderIds`
  let items = []
  try {
    const res = await fetch(url, {
      headers: { Authorization: `MediaBrowser Token="${apiKey}"` },
      signal: AbortSignal.timeout(15_000),
    })
    if (res.ok) {
      const data = await res.json()
      items = data.Items ?? []
    }
  } catch {
    items = []
  }

  const score = (it) => {
    const tmdb = it.ProviderIds?.Tmdb != null ? parseInt(String(it.ProviderIds.Tmdb), 10) : null
    if (movie.tmdbId != null && tmdb === movie.tmdbId) return 0
    if (movie.year != null && it.ProductionYear === movie.year &&
        String(it.Name ?? '').toLowerCase().includes(movie.title.toLowerCase().replace(/[“”"]/g, ''))) return 1
    if (movie.year != null && it.ProductionYear === movie.year) return 2
    return 3
  }
  const best = items.slice().sort((a, b) => score(a) - score(b))[0]
  let result = null
  if (best && best.RunTimeTicks) {
    const video = (best.MediaStreams ?? []).find((s) => s.Type === 'Video')
    const langs = (streams) => [...new Set((streams ?? []).map((s) => s.Language).filter(Boolean))]
    result = {
      jellyfinItemId: best.Id,
      matchedName: best.Name,
      runtimeMs: Math.round(best.RunTimeTicks / 10_000),
      frameRate: video?.RealFrameRate ?? video?.AverageFrameRate ?? null,
      audioLanguages: langs((best.MediaStreams ?? []).filter((s) => s.Type === 'Audio')),
      subtitleLanguages: langs((best.MediaStreams ?? []).filter((s) => s.Type === 'Subtitle')),
      tmdbMatched: score(best) === 0,
    }
  }
  cache.set(cacheKey, result)
  return result
}
