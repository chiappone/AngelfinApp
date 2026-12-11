// Mirror of AngelFinApp/src/lib/filter-actions.ts (kept in sync manually — that
// file is app source we must not import from a plain-node script).
// Central mapping from content category -> default playback action.

export const DEFAULT_ACTION_BY_CATEGORY = {
  language: 'mute', // profanity/blasphemy: mute the words, keep the video
  sexNudity: 'skip',
  violence: 'skip',
  substances: 'skip',
  misc: 'skip',
}

/**
 * Resolve the playback action for an entry. An explicit requested action
 * ('mute' | 'skip') always wins; otherwise the category default applies
 * (language -> mute is the key default that must be preserved on export).
 */
export function resolveAction(category, requested) {
  if (requested === 'mute' || requested === 'skip') return requested
  return DEFAULT_ACTION_BY_CATEGORY[category] ?? 'skip'
}
