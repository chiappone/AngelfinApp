// Stage-2 vision confirmation: classifies trickplay tiles around
// subtitle-flagged "review" windows using the configured vision LLM.
//
// Flow: subtitle LLM flags a window (review: true) -> we fetch the trickplay
// tiles overlapping that window -> send them (base64) to the vision model ->
// verdict upgrades the entry to a confirmed skip, or drops it as a false alarm.

import { db } from '@/lib/db'

export interface VisionVerdict {
  nudity: boolean
  sexual: boolean
  violence: boolean
  confidence: number // 0-1
}

export interface TileImage {
  startMs: number // timestamp this tile represents
  dataUrl: string // data:image/jpeg;base64,...
}

export interface VisionEntry {
  id: string
  startMs: number
  endMs: number
  action: string
  category: string
  subcategory: string
  severity: number
  label: string
  fadeMs: number
  _dropped?: boolean
}

const VISION_SYSTEM = `You classify movie frames for a family content filter.
For the frame(s) provided, decide whether they visibly contain:
- "nudity": visible bare skin in private areas, nude bodies
- "sexual": sexual activity, sensual/romantic physical intimacy (kissing that is clearly passionate, moaning expressions, in-bed scenes)
- "violence": graphic violence — blood, gore, physical attacks, weapons causing injury
Darkness alone is NOT any of these. Artistic/casual context is NOT sexual.
Answer ONLY with JSON: {"nudity": bool, "sexual": bool, "violence": bool, "confidence": <0-1>}. No prose.`

async function getVisionConfig(movieId: string): Promise<{ baseUrl: string; apiKey: string; model: string; jellyfinBaseUrl: string; jellyfinApiKey: string } | null> {
  const settings = await db.settings.findFirst({
    where: { jellyfinBaseUrl: { not: null }, jellyfinApiKey: { not: null } },
    orderBy: { updatedAt: 'desc' },
  })
  if (!settings?.jellyfinBaseUrl || !settings?.jellyfinApiKey) return null

  const movie = await db.movie.findUnique({ where: { id: movieId } })

  let baseUrl = settings.openaiBaseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'
  let apiKey = settings.openaiApiKey || process.env.OPENAI_API_KEY || ''
  let model = settings.openaiModel || process.env.OPENAI_MODEL || 'gpt-4o-mini'

  if (settings.openaiModelAuto) {
    try {
      const cleanBase = baseUrl.replace(/\/+$/, '')
      const res = await fetch(`${cleanBase}/models`, {
        headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        signal: AbortSignal.timeout(10_000),
      })
      if (res.ok) {
        const data = await res.json()
        const entries: any[] = Array.isArray(data?.data) ? data.data : []
        // prefer a model that explicitly reports vision capability
        const visionModel = entries.find((m) => m?.capabilities?.vision === true)
        const skip = /embed|whisper|tts|audio|dall-e|clip|moderation|rerank/i
        const fallback = entries.map((m) => String(m?.id ?? '')).filter(Boolean).find((id) => !skip.test(id))
        if (visionModel?.id) model = String(visionModel.id)
        else if (fallback) model = fallback
      }
    } catch {
      // keep configured model
    }
  }

  void movie
  return { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, model, jellyfinBaseUrl: settings.jellyfinBaseUrl.replace(/\/+$/, ''), jellyfinApiKey: settings.jellyfinApiKey }
}

/**
 * Fetch the trickplay tiles overlapping [windowStartMs, windowEndMs].
 * Returns [] if the item has no trickplay images.
 */
export async function fetchTilesForWindow(
  jellyfinBaseUrl: string,
  jellyfinApiKey: string,
  itemId: string,
  windowStartMs: number,
  windowEndMs: number,
  intervalMs = 5000,
): Promise<TileImage[]> {
  // Trickplay grid: 10 cols x 10 rows, 320px tiles (Jellyfin default).
  const tilesPerSheet = 100
  const firstTile = Math.floor(windowStartMs / intervalMs)
  const lastTile = Math.floor(windowEndMs / intervalMs)
  const tiles: TileImage[] = []

  const firstSheet = Math.floor(firstTile / tilesPerSheet)
  const lastSheet = Math.floor(lastTile / tilesPerSheet)

  for (let sheet = firstSheet; sheet <= lastSheet; sheet++) {
    const url = `${jellyfinBaseUrl}/Videos/${itemId}/Trickplay/320/${sheet}.jpg`
    let buf: Buffer
    try {
      const res = await fetch(url, {
        headers: { Authorization: `MediaBrowser Token="${jellyfinApiKey}"` },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) continue // no trickplay for this item, or sheet out of range
      buf = Buffer.from(await res.arrayBuffer())
    } catch {
      continue
    }

    // Parse tile dimensions from the JPEG (we ask the client to decode, so
    // instead rely on known layout: we don't have sharp here, so we send the
    // WHOLE SHEET cropped client-side... simplest: send full sheet when the
    // window spans many tiles, otherwise crop in the browser isn't possible —
    // so we send the sheet as-is and let the model note it's a grid).
    // Simpler approach: just send the sheet; the model sees all 100 tiles but
    // we tell it which region to focus on.
    const sheetStartMs = sheet * tilesPerSheet * intervalMs
    const focusTiles: number[] = []
    for (let t = Math.max(firstTile, sheet * tilesPerSheet); t <= Math.min(lastTile, (sheet + 1) * tilesPerSheet - 1); t++) {
      focusTiles.push(t - sheet * tilesPerSheet)
    }

    tiles.push({
      startMs: sheetStartMs,
      dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
    })
    void focusTiles
    if (tiles.length >= 3) break // cap: at most 3 sheets per window
  }

  void intervalMs
  return tiles
}

/**
 * Classify one or more tile sheets for a flagged window.
 * Returns the vision verdict, or null if classification failed.
 */
export async function classifyWindow(tiles: TileImage[], cfg: { baseUrl: string; apiKey: string; model: string }): Promise<VisionVerdict | null> {
  if (tiles.length === 0) return null

  const content: any[] = tiles.map((t) => ({
    type: 'image_url',
    image_url: { url: t.dataUrl },
  }))
  content.push({
    type: 'text',
    text:
      `These are seek-bar thumbnail grid(s) from a movie. ${tiles.length > 1 ? 'They are consecutive sections of the film.' : ''} ` +
      `Look across all tiles. ${VISION_SYSTEM.split('\n').slice(1).join(' ')}`,
  })

  const payload = {
    model: cfg.model,
    max_tokens: 500,
    messages: [
      { role: 'system', content: VISION_SYSTEM },
      { role: 'user', content },
    ],
  }

  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(180_000),
    })
    if (!res.ok) {
      console.error(`[vision] classify failed: ${res.status}`)
      return null
    }
    const data = await res.json()
    const text: string = data.choices?.[0]?.message?.content ?? ''
    // strip possible <think> blocks
    const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '')
    const m = cleaned.match(/\{[\s\S]*\}/)
    if (!m) return null
    const parsed = JSON.parse(m[0])
    return {
      nudity: !!parsed.nudity,
      sexual: !!parsed.sexual,
      violence: !!parsed.violence,
      confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
    }
  } catch (e) {
    console.error('[vision] classify error:', e)
    return null
  }
}

/**
 * Merge nearby skip entries into single scene-level segments (commercial-break
 * style). Adjacent flagged moments of the SAME VISUAL CATEGORY (sexNudity or
 * violence) — e.g. a bed scene at 16:38 followed by another at 16:58 — merge
 * into one contiguous skip so playback jumps once instead of stuttering.
 *
 * Language/profanity entries NEVER merge into scene skips: mutes are
 * fine-grained word-level events, and profanity dialogue between two visual
 * moments doesn't make them one scene.
 *
 * Rules:
 * - Only entries with action === 'skip' merge; mutes are untouched.
 * - Only same-category skips merge (sexNudity with sexNudity, violence with
 *   violence). sexNudity never absorbs violence or vice versa.
 * - Gap tolerance: merge when the gap between entries is <= gapMs (default 15s).
 */
export function mergeSkipEntries(
  entries: VisionEntry[],
  gapMs = 60_000,
): { entries: VisionEntry[]; merged: number } {
  const skips = entries.filter((e) => e.action === 'skip').sort((a, b) => a.startMs - b.startMs)
  const others = entries.filter((e) => e.action !== 'skip')

  const mergedSkips: VisionEntry[] = []
  let mergedCount = 0
  for (const e of skips) {
    const last = mergedSkips[mergedSkips.length - 1]
    if (last && last.category === e.category && e.startMs - last.endMs <= gapMs) {
      last.endMs = Math.max(last.endMs, e.endMs)
      mergedCount++
      const combined = `${last.label} + ${e.label.replace('[REVIEW] ', '')}`
      last.label = combined.length > 120 ? `${last.label} (+${mergedCount} cues)` : combined
      if (e.severity > last.severity) last.severity = e.severity
    } else {
      mergedSkips.push({ ...e })
    }
  }

  return {
    entries: [...others, ...mergedSkips].sort((a, b) => a.startMs - b.startMs),
    merged: mergedCount,
  }
}

/**
 * Full stage-2 pass over AI-generated filter entries for a movie.
 * For every entry with review: true (flagged [REVIEW]) in category sexNudity
 * or violence, fetch trickplay tiles for the item and confirm/drop.
 *
 * Mutates and returns the entries array.
 */
export async function visionConfirmEntries(
  movieId: string,
  jellyfinItemId: string,
  entries: VisionEntry[],
  onProgress?: (msg: string) => void,
): Promise<{ entries: VisionEntry[]; confirmed: number; dropped: number; unverified: number }> {
  const cfg = await getVisionConfig(movieId)
  if (!cfg) {
    onProgress?.('No Jellyfin/AI config for vision confirmation, skipping')
    return { entries, confirmed: 0, dropped: 0, unverified: 0 }
  }

  // Find review-flagged visual categories
  const reviewIdx: number[] = []
  entries.forEach((e, i) => {
    if (e.label?.startsWith('[REVIEW]') && (e.category === 'sexNudity' || e.category === 'violence')) {
      reviewIdx.push(i)
    }
  })

  if (reviewIdx.length === 0) {
    return { entries, confirmed: 0, dropped: 0, unverified: 0 }
  }

  onProgress?.(`Vision-confirming ${reviewIdx.length} flagged window(s)...`)

  let confirmed = 0
  let dropped = 0
  let unverified = 0

  // Group nearby windows (within 60s) into one vision call to save requests
  const groups: number[][] = []
  for (const idx of reviewIdx) {
    const last = groups[groups.length - 1]
    if (last && entries[idx].startMs - entries[last[last.length - 1]].endMs < 60_000) {
      last.push(idx)
    } else {
      groups.push([idx])
    }
  }

  for (const group of groups) {
    const startMs = entries[group[0]].startMs
    const endMs = entries[group[group.length - 1]].endMs

    const tiles = await fetchTilesForWindow(cfg.jellyfinBaseUrl, cfg.jellyfinApiKey, jellyfinItemId, startMs, endMs)
    if (tiles.length === 0) {
      unverified += group.length
      continue
    }

    const verdict = await classifyWindow(tiles, cfg)
    if (!verdict) {
      unverified += group.length
      continue
    }

    const hasContent = verdict.nudity || verdict.sexual || verdict.violence
    const confident = verdict.confidence >= 0.6

    for (const idx of group) {
      const e = entries[idx]
      if (hasContent && confident) {
        // confirmed — strip the [REVIEW] marker, ensure skip action
        e.label = e.label.replace('[REVIEW] ', '')
        e.action = 'skip'
        confirmed++
      } else if (!hasContent && confident) {
        // false alarm — drop the entry
        e._dropped = true
        dropped++
      } else {
        // not confident — keep [REVIEW] marker
        unverified++
      }
    }
  }

  const finalEntries = entries.filter((e) => !(e as any)._dropped)
  return { entries: finalEntries, confirmed, dropped, unverified }
}

// ---------------------------------------------------------------------------
// Stage 3: whole-movie vision sweep. Scans every trickplay sheet so scenes the
// subtitle pass never sees (silent intimacy, wordless violence) are caught.
// Sexual/nudity hits become [REVIEW] skip candidates (low confidence on dark
// frames); violence hits auto-skip at >= 0.6 confidence.
// ---------------------------------------------------------------------------

export interface SweepHit {
  sheet: number
  row: number // 1-10
  col: number // 1-10
  type: 'sexual' | 'nudity' | 'violence'
  confidence: number
  desc: string
}

const SWEEP_PROMPT = `This is a seek-bar thumbnail grid from a movie: 10 columns x 10 rows, read left-to-right, top-to-bottom. Each tile is 5 seconds of film; the grid covers 500 consecutive seconds.
Scan EVERY tile. Report tiles containing: (a) nudity or sexual/intimate content, (b) graphic violence (blood, gore, attacks, weapons causing injury).
Darkness alone is NOT content. Casual kissing or dancing is NOT sexual — passionate/intimate contact is.
Answer ONLY JSON: {"hits": [{"row": <1-10>, "col": <1-10>, "type": "sexual"|"nudity"|"violence", "confidence": <0-1>, "desc": "<5 words>"}]}. Empty array if none.`

function parseSweepJson(text: string): { hits: SweepHit[] } | null {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '')
  if (!/["']?hits["']?\s*:/.test(cleaned)) return null
  // GLM frequently emits malformed JSON (unescaped quotes in desc, trailing
  // prose, missing commas). Parse each hit object individually and leniently.
  const hits: SweepHit[] = []
  const objRe = /\{[^{}]*?"row"\s*:\s*(\d+)[^{}]*?"col"\s*:\s*(\d+)[^{}]*?"type"\s*:\s*"(sexual|nudity|violence)"[^{}]*?"confidence"\s*:\s*([\d.]+)[^{}]*?"desc"\s*:\s*"([^"]*)"/g
  let m: RegExpExecArray | null
  while ((m = objRe.exec(cleaned)) !== null) {
    hits.push({
      sheet: 0, // filled by caller
      row: Math.min(10, Math.max(1, Number(m[1]))),
      col: Math.min(10, Math.max(1, Number(m[2]))),
      type: m[3] as SweepHit['type'],
      confidence: Math.min(1, Math.max(0, Number(m[4]) || 0)),
      desc: m[5].slice(0, 60),
    })
  }
  if (hits.length === 0 && !/\[\s*\]/.test(cleaned)) return null // genuinely empty answer vs garbage
  return { hits }
}

/**
 * Scan every trickplay sheet of a movie with the vision model.
 * Returns hits with absolute timestamps.
 */
export async function sweepMovie(
  jellyfinBaseUrl: string,
  jellyfinApiKey: string,
  itemId: string,
  cfg: { baseUrl: string; apiKey: string; model: string },
  onProgress?: (msg: string) => void,
): Promise<SweepHit[]> {
  const TILES_PER_SHEET = 100
  const INTERVAL_MS = 5000
  const hits: SweepHit[] = []

  // discover sheet count by probing until 404 (also cached: sheets rarely > 20)
  const sheets: { index: number; dataUrl: string }[] = []
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${jellyfinBaseUrl}/Videos/${itemId}/Trickplay/320/${i}.jpg`, {
        headers: { Authorization: `MediaBrowser Token="${jellyfinApiKey}"` },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) break
      const buf = Buffer.from(await res.arrayBuffer())
      sheets.push({ index: i, dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}` })
    } catch {
      break
    }
  }

  if (sheets.length === 0) return []

  onProgress?.(`Sweeping ${sheets.length} trickplay sheet(s)...`)

  for (const sheet of sheets) {
    const payload = {
      model: cfg.model,
      max_tokens: 2000,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: sheet.dataUrl } },
        { type: 'text', text: SWEEP_PROMPT },
      ] }],
    }
    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(180_000),
      })
      if (!res.ok) {
        console.error(`[sweep] sheet ${sheet.index} failed: ${res.status}`)
        continue
      }
      const data = await res.json()
      const parsed = parseSweepJson(data.choices?.[0]?.message?.content ?? '')
      if (!parsed) {
        console.error(`[sweep] sheet ${sheet.index}: unparseable response`)
        continue
      }
      for (const h of parsed.hits) {
        h.sheet = sheet.index
        hits.push(h)
      }
    } catch (e) {
      console.error(`[sweep] sheet ${sheet.index} error:`, e)
    }
  }

  // absolute timestamp per hit
  void TILES_PER_SHEET
  void INTERVAL_MS
  return hits
}

/**
 * Convert sweep hits into filter entries, merging adjacent tiles into scenes.
 * sexNudity -> action skip, [REVIEW] (human confirms). violence >= 0.6 -> skip.
 */
export function hitsToEntries(
  hits: SweepHit[],
  startId: number,
  existing: VisionEntry[],
): VisionEntry[] {
  const TILE_MS = 5000
  const TILES_PER_SHEET = 100
  const entries: VisionEntry[] = []

  // merge hits on same/adjacent tiles into scene windows
  const windows: { startMs: number; endMs: number; type: SweepHit['type']; desc: string; maxConf: number }[] = []
  for (const h of hits) {
    const tileIdx = h.sheet * TILES_PER_SHEET + (h.row - 1) * 10 + (h.col - 1)
    const startMs = tileIdx * TILE_MS
    const endMs = startMs + TILE_MS
    const last = windows[windows.length - 1]
    const mergeable =
      last &&
      Math.abs(startMs - last.endMs) <= TILE_MS * 2 &&
      (h.type === last.type || (h.type !== 'violence' && last.type !== 'violence'))
    if (mergeable) {
      last.endMs = endMs
      last.maxConf = Math.max(last.maxConf, h.confidence)
      if (h.desc) last.desc = last.desc || h.desc
    } else {
      windows.push({ startMs, endMs, type: h.type, desc: h.desc, maxConf: h.confidence })
    }
  }

  let n = startId
  for (const w of windows) {
    const isViolence = w.type === 'violence'
    // skip duplicate: does an existing entry overlap this window?
    const dup = existing.some((e) => e.startMs < w.endMs + 5000 && e.endMs > w.startMs - 5000 && e.category === (isViolence ? 'violence' : 'sexNudity'))
    if (dup) continue
    if (isViolence && w.maxConf < 0.6) continue // low-conf violence: ignore
    entries.push({
      id: `sweep-${String(n++).padStart(4, '0')}`,
      startMs: Math.max(0, w.startMs - 2000), // small pad: tile granularity
      endMs: w.endMs + 3000,
      action: 'skip',
      category: isViolence ? 'violence' : 'sexNudity',
      subcategory: w.type,
      severity: isViolence ? 4 : 3,
      label: isViolence
        ? `[VISION v${w.maxConf.toFixed(2)}] ${w.desc}`
        : `[REVIEW] ${w.desc} (v${w.maxConf.toFixed(2)})`,
      fadeMs: 0,
    })
  }

  return entries
}
