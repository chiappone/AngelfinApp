import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { db } from '@/lib/db'

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'movie'
}

interface RawEntry {
  id?: string
  startMs?: number
  endMs?: number
  action?: string
  recommendedAction?: string
  category?: string
  subcategory?: string
  severity?: number
  label?: string
}

async function getJellyfinItem(baseUrl: string, apiKey: string, title: string) {
  try {
    const url = `${baseUrl.replace(/\/+$/, '')}/Items?searchTerm=${encodeURIComponent(title)}&Recursive=true&IncludeItemTypes=Movie&Limit=1&Fields=Path,MediaStreams,RunTimeTicks`
    const res = await fetch(url, {
      headers: { Authorization: `MediaBrowser Token="${apiKey}"` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) return null
    const data = await res.json()
    return data.Items?.[0] ?? null
  } catch {
    return null
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: filterIdParam } = await params
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Get user's Jellyfin settings
  const settings = await db.settings.findUnique({ where: { userId: session.user.id } })
  if (!settings?.jellyfinBaseUrl || !settings?.jellyfinApiKey) {
    return NextResponse.json({ error: 'Jellyfin not configured. Set up Jellyfin in Settings.' }, { status: 400 })
  }

  // Get filter with movie info
  const filter = await db.filter.findUnique({
    where: { id: filterIdParam },
    include: { movie: true },
  })
  if (!filter) {
    return NextResponse.json({ error: 'Filter not found' }, { status: 404 })
  }

  const movie = filter.movie
  const filterData = JSON.parse(filter.filtersJson)

  // Raw entries in app shape: {id, startMs, endMs, action, category, subcategory, severity, label, ...}
  const rawEntries: RawEntry[] = filterData.filters || filterData.segments || filterData.items || filterData

  // Jellyfin item: runtime + frame rate for the edition block
  const base = settings.jellyfinBaseUrl.replace(/\/+$/, '')
  const item = await getJellyfinItem(base, settings.jellyfinApiKey, movie.title)
  const runtimeMs = item?.RunTimeTicks ? Math.round(item.RunTimeTicks / 10000) : 0
  const videoStream = (item?.MediaStreams || []).find((s: { Type?: string }) => s.Type === 'Video')
  const frameRate = videoStream?.RealFrameRate || videoStream?.AverageFrameRate || 23.976

  if (!runtimeMs) {
    return NextResponse.json(
      { error: 'Could not determine runtime from Jellyfin (required non-null edition.runtimeMs). Is the movie in the Jellyfin library?' },
      { status: 400 }
    )
  }

  // Convert app-shape entries -> v1 Filter Document entries
  const entries = rawEntries.map((e) => {
    const id = e.id || ''
    const source = id.startsWith('sweep') || id.startsWith('vision') ? 'sweep' : 'llm'
    const label = (e.label || '').replace(/^\[REVIEW\]\s*/, '')
    const action = e.recommendedAction || e.action || 'skip'
    return {
      startMs: Math.round(e.startMs ?? 0),
      endMs: Math.round(e.endMs ?? 0),
      recommendedAction: action,
      category: e.category || 'misc',
      subcategory: e.subcategory || '',
      severity: Math.round(e.severity ?? 3),
      label,
      provenance: { source },
    }
  })

  // Coverage: mark categories with entries as complete, others notAnalyzed
  const entryCategories = new Set(entries.map((en) => en.category))
  const coverage = {
    language: entryCategories.has('language') ? 'complete' : 'notAnalyzed',
    sexNudity: entryCategories.has('sexNudity') ? 'complete' : 'notAnalyzed',
    violence: entryCategories.has('violence') ? 'complete' : 'notAnalyzed',
    substances: entryCategories.has('substances') ? 'complete' : 'notAnalyzed',
    misc: 'complete' as const,
  }

  const filterDocument = {
    schemaVersion: 1,
    filterId: `flt_${slugify(movie.title)}${movie.year ? `_${movie.year}` : ''}`,
    revisionId: null,
    revision: 1,
    work: {
      tmdbId: movie.tmdbId ?? null,
      imdbId: movie.imdbId ?? null,
      title: movie.title,
      year: movie.year ?? null,
      mediaType: movie.mediaType || 'movie',
    },
    edition: {
      name: 'theatrical',
      runtimeMs,
      frameRate,
      audioLanguage: 'en',
    },
    coverage,
    entries,
    meta: {
      label: filter.label,
      description: filter.description || '',
    },
  }

  // POST to Jellyfin Angelfin plugin API
  const jellyfinRes = await fetch(`${base}/Angelfin/Filters`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Emby-Token': settings.jellyfinApiKey,
    },
    body: JSON.stringify(filterDocument),
  })

  if (!jellyfinRes.ok) {
    const errorText = await jellyfinRes.text()
    console.error('Jellyfin deploy failed:', jellyfinRes.status, errorText)
    return NextResponse.json(
      { error: `Jellyfin returned ${jellyfinRes.status}: ${errorText}` },
      { status: jellyfinRes.status }
    )
  }

  const result = await jellyfinRes.json()
  return NextResponse.json(result)
}
