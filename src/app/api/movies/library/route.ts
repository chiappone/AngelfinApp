import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'

// GET /api/movies/library — movies that already have at least one filter
export async function GET() {
  try {
    const movies = await db.movie.findMany({
      where: { filters: { some: {} } },
      include: {
        filters: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: { updatedAt: 'desc' },
    })
    return NextResponse.json(movies)
  } catch (e) {
    console.error('[library] failed:', e)
    return NextResponse.json({ error: 'Failed to load library' }, { status: 500 })
  }
}
