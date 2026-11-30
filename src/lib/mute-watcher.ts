// Playback mute watcher: polls Jellyfin sessions and auto-mutes profanity
// segments during active playback. Started from src/instrumentation.ts.
//
// - Matches the playing item to an Angelfin movie via TMDB/IMDB id, falling
//   back to title+year.
// - Mute segments come from the movie's latest Filter.filtersJson entries with
//   action === 'mute'.
// - Only unmutes when Angelfin itself issued the mute (never overrides a
//   user's manual mute).

import { db } from '@/lib/db'

interface FilterSegment {
  startMs: number
  endMs: number
}

interface SessionState {
  mutedByUs: boolean
  userWasMuted: boolean
  skippedSegments: Set<string> // segment keys already seeked past this session
}

interface MovieFilterIndex {
  byTmdb: Map<number, { mute: FilterSegment[]; skip: FilterSegment[] }>
  byImdb: Map<string, { mute: FilterSegment[]; skip: FilterSegment[] }>
  byTitleYear: Map<string, { mute: FilterSegment[]; skip: FilterSegment[] }>
}

const POLL_MS = 300
const FILTER_REFRESH_MS = 60_000
// Default lead when no Settings value exists: mutes fire this many ms BEFORE a
// segment starts (and release 200ms after it ends) to compensate for the
// client's ~1s position-report lag. Configurable per-user via Settings.muteLeadMs.
const DEFAULT_MUTE_LEAD_MS = parseInt(process.env.ANGELFIN_MUTE_LEAD_MS || '800', 10)

const sessionStates = new Map<string, SessionState>()
let filterIndex: MovieFilterIndex = { byTmdb: new Map(), byImdb: new Map(), byTitleYear: new Map() }
let lastFilterLoad = 0
let running = false

// ── PLG-061 mutual exclusion ────────────────────────────────────────────────
// The AngelFin Jellyfin plugin owns enforcement for a session when its filter
// matched (TMDB + runtime) — it publishes that ownership at GET /AngelFin/claims.
// While a session is claimed, THIS WATCHER MUST STAND DOWN (no Mute/Unmute/Seek).
// See angelfin-plugin docs/MUTUAL-EXCLUSION.md. A probe failure / 404 (older
// plugin build) means "no claims known" → watcher behaves as before.
const CLAIMS_CACHE_MS = 2000
let claimsCache: { ids: Set<string>; fetchedAt: number } | null = null

async function getClaimedSessions(baseUrl: string, apiKey: string): Promise<Set<string>> {
  if (claimsCache && Date.now() - claimsCache.fetchedAt < CLAIMS_CACHE_MS) return claimsCache.ids
  let ids = new Set<string>()
  try {
    const res = await fetch(`${baseUrl}/AngelFin/claims`, {
      headers: { Authorization: `MediaBrowser Token="${apiKey}"`, Accept: 'application/json' },
      signal: AbortSignal.timeout(1500),
    })
    if (res.ok) {
      const data: any = await res.json()
      ids = new Set<string>(
        (Array.isArray(data?.sessions) ? data.sessions : [])
          .map((s: any) => String(s?.sessionId))
          .filter(Boolean),
      )
      if (ids.size > 0) {
        console.log(`[mute-watcher] plugin claims ${ids.size} session(s) — standing down (PLG-061)`)
      }
    }
  } catch {
    // Endpoint absent/unreachable → no claims known; proceed (legacy behavior).
  }
  claimsCache = { ids, fetchedAt: Date.now() }
  return ids
}

function extractSegments(filtersJson: string): { mute: FilterSegment[]; skip: FilterSegment[] } {
  const empty = { mute: [] as FilterSegment[], skip: [] as FilterSegment[] }
  try {
    const data = JSON.parse(filtersJson)
    const entries = Array.isArray(data) ? data : (data.filters || data.segments || data.items || [])
    if (!Array.isArray(entries)) return empty
    const out = empty
    for (const e of entries) {
      if (!e || typeof e.startMs !== 'number' || typeof e.endMs !== 'number') continue
      if (e.action === 'mute') out.mute.push({ startMs: e.startMs, endMs: e.endMs })
      else if (e.action === 'skip') out.skip.push({ startMs: e.startMs, endMs: e.endMs })
    }
    return out
  } catch {
    return empty
  }
}

async function loadFilterIndex(): Promise<MovieFilterIndex> {
  const movies = await db.movie.findMany({
    include: { filters: { orderBy: { updatedAt: 'desc' }, take: 1 } },
  })
  const idx: MovieFilterIndex = { byTmdb: new Map(), byImdb: new Map(), byTitleYear: new Map() }
  for (const movie of movies) {
    const filter = movie.filters[0]
    if (!filter) continue
    const segs = extractSegments(filter.filtersJson)
    if (segs.mute.length === 0 && segs.skip.length === 0) continue
    if (movie.tmdbId != null) idx.byTmdb.set(movie.tmdbId, segs)
    if (movie.imdbId) idx.byImdb.set(movie.imdbId, segs)
    idx.byTitleYear.set(`${movie.title.toLowerCase()}|${movie.year ?? ''}`, segs)
  }
  return idx
}

function findSegments(item: any): { mute: FilterSegment[]; skip: FilterSegment[] } | undefined {
  const ids = item?.ProviderIds || {}
  if (ids.Tmdb) {
    const tmdb = parseInt(String(ids.Tmdb), 10)
    if (!isNaN(tmdb) && filterIndex.byTmdb.has(tmdb)) return filterIndex.byTmdb.get(tmdb)
  }
  if (ids.Imdb && filterIndex.byImdb.has(String(ids.Imdb))) return filterIndex.byImdb.get(String(ids.Imdb))
  const titleKey = `${String(item?.Name || '').toLowerCase()}|${item?.ProductionYear ?? ''}`
  return filterIndex.byTitleYear.get(titleKey)
}

function inSegment(segs: FilterSegment[], posMs: number): boolean {
  for (const s of segs) {
    if (posMs >= s.startMs && posMs < s.endMs) return true
  }
  return false
}

async function sendCommand(baseUrl: string, apiKey: string, sessionId: string, command: 'Mute' | 'Unmute' | 'Play'): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/Sessions/${sessionId}/Command/${command}`, {
      method: 'POST',
      headers: { Authorization: `MediaBrowser Token="${apiKey}"` },
      signal: AbortSignal.timeout(5000),
    })
    return res.status === 204 || res.ok
  } catch (e) {
    console.error(`[mute-watcher] ${command} failed for session ${sessionId}:`, e)
    return false
  }
}

// Seek past a skip segment (commercial-break style jump). CRITICAL: Moonfin
// IGNORES the JSON-body form ({SeekPositionTicks} in body, 204 but no jump —
// verified live); it only honors the QUERY-PARAM form. Ticks = ms * 10,000.
async function seekTo(baseUrl: string, apiKey: string, sessionId: string, positionMs: number): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/Sessions/${sessionId}/Playing/Seek?seekPositionTicks=${Math.round(positionMs * 10_000)}`, {
      method: 'POST',
      headers: { Authorization: `MediaBrowser Token="${apiKey}"` },
      signal: AbortSignal.timeout(5000),
    })
    return res.status === 204 || res.ok
  } catch (e) {
    console.error(`[mute-watcher] seek failed for session ${sessionId}:`, e)
    return false
  }
}

async function getJellyfinConfig(): Promise<{ baseUrl: string; apiKey: string; muteLeadMs: number } | null> {
  const envUrl = process.env.ANGELFIN_JF_URL
  const envKey = process.env.ANGELFIN_JF_API_KEY
  let muteLeadMs = DEFAULT_MUTE_LEAD_MS
  if (envUrl && envKey) return { baseUrl: envUrl.replace(/\/+$/, ''), apiKey: envKey, muteLeadMs }
  const settings = await db.settings.findFirst({
    where: { jellyfinBaseUrl: { not: null }, jellyfinApiKey: { not: null } },
    orderBy: { updatedAt: 'desc' },
  })
  if (!settings?.jellyfinBaseUrl || !settings?.jellyfinApiKey) return null
  if (settings.muteLeadMs != null) {
    muteLeadMs = Math.min(3000, Math.max(0, settings.muteLeadMs))
  }
  return { baseUrl: settings.jellyfinBaseUrl.replace(/\/+$/, ''), apiKey: settings.jellyfinApiKey, muteLeadMs }
}

async function getSessions(baseUrl: string, apiKey: string): Promise<any[] | null> {
  try {
    const res = await fetch(`${baseUrl}/Sessions`, {
      headers: { Authorization: `MediaBrowser Token="${apiKey}"`, Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    return await res.json()
  } catch (e) {
    console.error('[mute-watcher] session poll failed:', e)
    return null
  }
}

async function tick(): Promise<void> {
  const cfg = await getJellyfinConfig()
  if (!cfg) return

  if (Date.now() - lastFilterLoad > FILTER_REFRESH_MS) {
    try {
      filterIndex = await loadFilterIndex()
      lastFilterLoad = Date.now()
    } catch (e) {
      console.error('[mute-watcher] filter index refresh failed:', e)
    }
  }

  const sessions = await getSessions(cfg.baseUrl, cfg.apiKey)
  if (!sessions) return

  // PLG-061: sessions the plugin owns (enforcing a confirmed filter match) are
  // off-limits to this watcher — the plugin is already muting/skipping them.
  const claimedSessions = await getClaimedSessions(cfg.baseUrl, cfg.apiKey)

  const activeIds = new Set<string>()
  for (const session of sessions) {
    const item = session.NowPlayingItem
    if (!item) continue
    activeIds.add(session.Id)

    if (claimedSessions.has(session.Id)) {
      // Plugin owns this session. Release any mute WE issued before standing
      // down (the plugin reconciles its own mutes), then skip entirely.
      const st = sessionStates.get(session.Id)
      if (st?.mutedByUs) {
        await sendCommand(cfg.baseUrl, cfg.apiKey, session.Id, 'Unmute')
        sessionStates.delete(session.Id)
      }
      continue
    }

    const segs = findSegments(item)
    if (!segs || (segs.mute.length === 0 && segs.skip.length === 0)) {
      // Nothing to filter for this item; clean up any state we hold.
      const st = sessionStates.get(session.Id)
      if (st?.mutedByUs) {
        await sendCommand(cfg.baseUrl, cfg.apiKey, session.Id, 'Unmute')
        sessionStates.delete(session.Id)
      }
      continue
    }

    const ps = session.PlayState || {}
    if (ps.IsPaused) continue

    const posMs = (ps.PositionTicks ?? 0) / 10_000

    // ── Skip handling (commercial-break style): when the playhead enters a
    // skip segment (minus lead), seek past its end. Track per-session so a
    // seek lag doesn't cause repeat seeks. Segments can be un-skipped by the
    // user seeking back into them (keyed by segment id), so we only skip
    // forward once per segment per session playback.
    let state = sessionStates.get(session.Id)
    if (!state) {
      state = { mutedByUs: false, userWasMuted: !!ps.IsMuted, skippedSegments: new Set() }
      sessionStates.set(session.Id, state)
    }

    const skipLead = Math.min(cfg.muteLeadMs, 800)
    for (const s of segs.skip) {
      const key = `${s.startMs}-${s.endMs}`
      const triggerMs = s.startMs - skipLead
      if (posMs >= triggerMs && posMs < s.endMs + 500 && !state.skippedSegments.has(key)) {
        const target = s.endMs + 500 // land just past the segment
        if (await seekTo(cfg.baseUrl, cfg.apiKey, session.Id, target)) {
          state.skippedSegments.add(key)
          console.log(`[mute-watcher] skipped ${item.Name} ${Math.round(s.startMs / 1000)}s-${Math.round(s.endMs / 1000)}s (was @ ${Math.round(posMs / 1000)}s)`)
        }
        break // one seek per tick
      }
    }

    const shouldMute = inSegment(
      segs.mute.map(s => ({ startMs: s.startMs - cfg.muteLeadMs, endMs: s.endMs + 200 })),
      posMs,
    )

    if (shouldMute && !state.mutedByUs && !state.userWasMuted && !ps.IsMuted) {
      if (await sendCommand(cfg.baseUrl, cfg.apiKey, session.Id, 'Mute')) {
        state.mutedByUs = true
        console.log(`[mute-watcher] muted ${item.Name} @ ${Math.round(posMs / 1000)}s`)
      }
    } else if (!shouldMute && state.mutedByUs) {
      if (await sendCommand(cfg.baseUrl, cfg.apiKey, session.Id, 'Unmute')) {
        state.mutedByUs = false
        console.log(`[mute-watcher] unmuted ${item.Name} @ ${Math.round(posMs / 1000)}s`)
      }
    } else if (!shouldMute && !state.mutedByUs) {
      // Re-evaluate user mute state each tick (user may unmute manually mid-word).
      state.userWasMuted = !!ps.IsMuted
    }
  }

  // Stop tracking sessions that ended; unmute anything we muted.
  for (const [sessionId, state] of sessionStates) {
    if (!activeIds.has(sessionId)) {
      if (state.mutedByUs) await sendCommand(cfg.baseUrl, cfg.apiKey, sessionId, 'Unmute')
      sessionStates.delete(sessionId)
    }
  }
}

export function startMuteWatcher(): void {
  if (running) return
  running = true
  console.log('[mute-watcher] started (poll %dms)', POLL_MS)
  const loop = async () => {
    try {
      await tick()
    } catch (e) {
      console.error('[mute-watcher] tick error:', e)
    }
    setTimeout(loop, POLL_MS)
  }
  loop()
}
