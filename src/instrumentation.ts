export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startMuteWatcher } = await import('@/lib/mute-watcher')
    startMuteWatcher()
  }
}
