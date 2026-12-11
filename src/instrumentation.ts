// Plugin is the primary enforcement executor (ARCHITECTURE-v2 §5.2/§9). The
// legacy Node mute-watcher is the MIGRATION FALLBACK for self-hosted setups
// with no plugin installed — it has no per-user preference awareness, so
// running it alongside the plugin double-executes. Opt in via
// ANGELFIN_MUTE_WATCHER=1 only when the plugin is NOT deployed.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.ANGELFIN_MUTE_WATCHER === '1') {
    const { startMuteWatcher } = await import('@/lib/mute-watcher')
    startMuteWatcher()
  }
}
