// In-memory job registry for async filter generation (single container).
export type JobStatus = 'queued' | 'running' | 'done' | 'error'

export interface GenerateJob {
  jobId: string
  movieId: string
  status: JobStatus
  stage: string
  error?: string
  result?: { filterId: string; totalEntries: number; stats: Record<string, number>; cuesProcessed: number }
  startedAt: string
  updatedAt: string
}

const jobs = new Map<string, GenerateJob>()

function touch(job: GenerateJob) {
  job.updatedAt = new Date().toISOString()
}

export function createJob(movieId: string): GenerateJob {
  // One active job per movie: replace any previous job entry.
  for (const [k, j] of jobs) {
    if (j.movieId === movieId) jobs.delete(k)
  }
  const job: GenerateJob = {
    jobId: `gen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    movieId,
    status: 'queued',
    stage: 'Queued',
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  jobs.set(job.jobId, job)
  return job
}

export function getJob(jobId: string): GenerateJob | undefined {
  return jobs.get(jobId)
}

export function getJobByMovie(movieId: string): GenerateJob | undefined {
  for (const j of jobs.values()) {
    if (j.movieId === movieId) return j
  }
  return undefined
}

export function setJobStage(jobId: string, stage: string) {
  const job = jobs.get(jobId)
  if (job) {
    job.stage = stage
    job.status = 'running'
    touch(job)
  }
}

export function markJobDone(jobId: string, result: GenerateJob['result']) {
  const job = jobs.get(jobId)
  if (job) {
    job.status = 'done'
    job.stage = 'Complete'
    job.result = result
    touch(job)
  }
}

export function markJobError(jobId: string, error: string) {
  const job = jobs.get(jobId)
  if (job) {
    job.status = 'error'
    job.stage = 'Failed'
    job.error = error
    touch(job)
  }
}
