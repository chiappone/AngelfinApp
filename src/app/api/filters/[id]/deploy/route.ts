import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { db } from '@/lib/db'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: filterId } = await params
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
    where: { id: filterId },
    include: { movie: true },
  })
  if (!filter) {
    return NextResponse.json({ error: 'Filter not found' }, { status: 404 })
  }

  const movie = filter.movie
  const filterData = JSON.parse(filter.filtersJson)

  // Build Angelfin-compatible filter set
  const angelfinFilter = {
    schemaVersion: '1.0',
    title: movie.title,
    year: movie.year,
    mediaType: movie.mediaType || 'movie',
    ids: {
      ...(movie.imdbId && { imdb: movie.imdbId }),
      ...(movie.tmdbId && { tmdb: String(movie.tmdbId) }),
    },
    release: {
      label: filter.label,
      runtimeMs: 0, // Will be populated by Jellyfin based on the actual item
    },
    filters: filterData.filters || filterData.segments || filterData.items || filterData,
  }

  // Calculate runtimeMs from filter entries
  const entries = angelfinFilter.filters
  if (entries.length > 0) {
    const maxEnd = Math.max(...entries.map((e: any) => e.endMs || 0))
    angelfinFilter.release.runtimeMs = maxEnd
  }

  const base = settings.jellyfinBaseUrl.replace(/\/+$/, '')

  // POST to Jellyfin Angelfin plugin API
  const jellyfinRes = await fetch(`${base}/Angelfin/Filters`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Emby-Token': settings.jellyfinApiKey,
    },
    body: JSON.stringify(angelfinFilter),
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
