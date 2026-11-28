// Central mapping from content category -> default playback action.
// Detection (classifiers) records what was found; this decides what the player does with it.
// Keep category keys in sync with the LLM classifier prompt in src/lib/classifiers/llm.ts.

export type FilterAction = 'mute' | 'skip'

// Action applied when a category has no explicit override.
export const DEFAULT_ACTION_BY_CATEGORY: Record<string, FilterAction> = {
  language: 'mute', // profanity/blasphemy: mute the words, keep the video
  sexNudity: 'skip',
  violence: 'skip',
  substances: 'skip',
  misc: 'skip',
}

export function resolveAction(category: string, requested?: string): FilterAction {
  if (requested === 'mute' || requested === 'skip') return requested
  return DEFAULT_ACTION_BY_CATEGORY[category] ?? 'skip'
}
