import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getJobByMovie } from '@/lib/generate-jobs'

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: movieId } = await params
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const job = getJobByMovie(movieId)
  if (!job) {
    return NextResponse.json({ status: 'idle' })
  }

  return NextResponse.json({
    jobId: job.jobId,
    status: job.status,
    stage: job.stage,
    error: job.error ?? null,
    result: job.result ?? null,
  })
}
