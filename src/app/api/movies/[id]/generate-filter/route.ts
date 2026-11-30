import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { db } from '@/lib/db'
import { createJob, setJobStage, markJobDone, markJobError } from '@/lib/generate-jobs'
import { runGeneration } from '@/lib/generate-pipeline'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: movieId } = await params
  const body = await req.json()
  const categories: string[] = body.categories || []
  const subtitleText: string | undefined = body.subtitleText

  if (!categories.length) {
    return NextResponse.json({ error: 'At least one category is required' }, { status: 400 })
  }

  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const movie = await db.movie.findUnique({ where: { id: movieId } })
  if (!movie) {
    return NextResponse.json({ error: 'Movie not found' }, { status: 404 })
  }

  // Start the generation as a fire-and-forget job; the client polls generate-status.
  const job = createJob(movieId)
  void runGeneration(movieId, categories, subtitleText, (stage) => {
    setJobStage(job.jobId, stage)
  })
    .then((result) => markJobDone(job.jobId, result ?? undefined))
    .catch((e) => markJobError(job.jobId, e instanceof Error ? e.message : String(e)))

  return NextResponse.json({ jobId: job.jobId, status: job.status }, { status: 202 })
}
