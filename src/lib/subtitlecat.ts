import * as cheerio from 'cheerio'

export interface SubtitlecatResult {
  id: string
  name: string
  url: string
  sourceLang?: string   // e.g. "English" — the language the subs were uploaded in
  langCount?: number    // how many languages are available
}

export interface SubtitlecatLanguage {
  lang: string         // display name, e.g. "Filipino", "Spanish (Latin America)"
  langCode: string     // code from URL, e.g. "tl", "es-419", "en"
  url: string          // direct .srt download URL
  isSource: boolean    // true if this is the original uploaded subtitle (not a translation)
}

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

// Language matching: maps various codes/names to a canonical form
const LANG_ALIASES: Record<string, string> = {
  'en': 'english', 'eng': 'english', 'english': 'english',
  'es': 'spanish', 'esp': 'spanish', 'spanish': 'spanish',
  'es-419': 'spanish', 'es-mx': 'spanish',
  'pt': 'portuguese', 'por': 'portuguese', 'portuguese': 'portuguese',
  'fr': 'french', 'fra': 'french', 'fre': 'french', 'french': 'french',
  'de': 'german', 'deu': 'german', 'ger': 'german', 'german': 'german',
  'it': 'italian', 'ita': 'italian', 'italian': 'italian',
  'ja': 'japanese', 'jpn': 'japanese', 'japanese': 'japanese',
  'ko': 'korean', 'kor': 'korean', 'korean': 'korean',
  'zh': 'chinese', 'zho': 'chinese', 'chi': 'chinese', 'chinese': 'chinese',
  'ru': 'russian', 'rus': 'russian', 'russian': 'russian',
  'ar': 'arabic', 'ara': 'arabic', 'arabic': 'arabic',
  'hi': 'hindi', 'hin': 'hindi', 'hindi': 'hindi',
  'tl': 'filipino', 'fil': 'filipino', 'filipino': 'filipino',
  'ro': 'romanian', 'ron': 'romanian', 'rum': 'romanian', 'romanian': 'romanian',
  'nl': 'dutch', 'nld': 'dutch', 'dutch': 'dutch',
  'sv': 'swedish', 'swe': 'swedish', 'swedish': 'swedish',
  'no': 'norwegian', 'nor': 'norwegian', 'norwegian': 'norwegian',
  'da': 'danish', 'dan': 'danish', 'danish': 'danish',
  'fi': 'finnish', 'fin': 'finnish', 'finnish': 'finnish',
  'pl': 'polish', 'pol': 'polish', 'polish': 'polish',
  'tr': 'turkish', 'tur': 'turkish', 'turkish': 'turkish',
  'th': 'thai', 'tha': 'thai', 'thai': 'thai',
  'vi': 'vietnamese', 'vie': 'vietnamese', 'vietnamese': 'vietnamese',
  'id': 'indonesian', 'ind': 'indonesian', 'indonesian': 'indonesian',
  'ms': 'malay', 'msa': 'malay', 'malay': 'malay',
  'hu': 'hungarian', 'hun': 'hungarian', 'hungarian': 'hungarian',
  'cs': 'czech', 'ces': 'czech', 'cze': 'czech', 'czech': 'czech',
  'el': 'greek', 'ell': 'greek', 'gre': 'greek', 'greek': 'greek',
  'he': 'hebrew', 'heb': 'hebrew', 'hebrew': 'hebrew',
  'uk': 'ukrainian', 'ukr': 'ukrainian', 'ukrainian': 'ukrainian',
}

function normalizeLang(raw: string): string {
  const key = raw.toLowerCase().trim()
  return LANG_ALIASES[key] || key
}

function langMatches(raw: string, target: string): boolean {
  return normalizeLang(raw) === normalizeLang(target)
}

/**
 * Search subtitlecat.com for subtitles matching a movie title.
 * Extracts source language and language count from search results.
 */
export async function searchSubtitlecat(title: string): Promise<SubtitlecatResult[]> {
  try {
    const searchUrl = `https://subtitlecat.com/index.php?search=${encodeURIComponent(title)}&show=20`
    const res = await fetch(searchUrl, {
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) return []

    const html = await res.text()
    const $ = cheerio.load(html)
    const results: SubtitlecatResult[] = []
    const seen = new Set<string>()

    // Each search result row has a link to subs/{id}/name.html
    // and text like "(translated from English)" + "N languages"
    $('a[href^="subs/"], a[href*="/subs/"]').each((_, el) => {
      const href: string = $(el).attr('href') || ''
      const match = href.match(/subs\/(\d+)\//)
      if (!match) return

      const id = match[1]
      if (seen.has(id)) return
      seen.add(id)

      const name = $(el).text().trim()
      if (!name || name.length < 3) return

      // Extract source language and language count from the full row text
      // Row format: "name (translated from English)  SIZE91 KB  8 downloads  8 languages"
      const rowText = $(el).closest('tr').text() || ''
      const sourceMatch = rowText.match(/translated from\s+(\w+)/i)
      const sourceLang = sourceMatch ? sourceMatch[1] : undefined

      // Language count: "N languages" or "N language"
      const langCountMatch = rowText.match(/(\d+)\s+language/i)
      const langCount = langCountMatch ? parseInt(langCountMatch[1]) : undefined

      const fullUrl: string = href.startsWith('http') ? href
        : `https://subtitlecat.com/${href.replace(/^\//, '')}`

      results.push({ id, name, url: fullUrl, sourceLang, langCount })
    })

    return results
  } catch (err) {
    console.error('[subtitlecat] Search failed:', err)
    return []
  }
}

/**
 * Get all available languages and their download URLs from a subtitle detail page.
 * Returns array sorted with source language first.
 */
export async function getSubtitlecatLanguages(detailUrl: string): Promise<SubtitlecatLanguage[]> {
  try {
    const res = await fetch(detailUrl, {
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) return []

    const html = await res.text()
    const $ = cheerio.load(html)
    const languages: SubtitlecatLanguage[] = []
    const seenUrls = new Set<string>()

    // Detail page has divs with language name as text, and download links inside
    // Structure: div > div > span > a[href*=".srt"]
    // The language name is in the parent div's text content
    $('a[href*=".srt"]').each((_, el) => {
      const href: string = $(el).attr('href') || ''
      if (!href.includes('.srt')) return

      const fullUrl: string = href.startsWith('http') ? href
        : `https://subtitlecat.com/${href.replace(/^\//, '')}`

      if (seenUrls.has(fullUrl)) return
      seenUrls.add(fullUrl)

      // Detail page structure per language:
      //   div.sub-single
      //     span > img.flag[alt="bg"]   (flag with lang code)
      //     span > "Bulgarian"           (language display name)
      //     span > a[href*=".srt"]      (download link)
      const subSingle = $(el).closest('.sub-single')
      const langSpan = subSingle.find('span').not(':has(a, img)').first()
      const flagImg = subSingle.find('img.flag').first()
      const lang = langSpan.text().trim() || flagImg.attr('alt') || ''

      // Extract language code from URL (e.g., "-en.srt", "-es-419.srt")
      const urlLangMatch = href.match(/-([a-z]{2,3}(?:-[a-z]+)?)\.srt$/)
      const langCode = urlLangMatch ? urlLangMatch[1] : ''

      languages.push({ lang, langCode, url: fullUrl, isSource: false })
    })

    // Mark the first entry as source (the first .srt link is the uploaded original)
    if (languages.length > 0) {
      languages[0].isSource = true
    }

    return languages
  } catch (err) {
    console.error('[subtitlecat] Get languages failed:', err)
    return []
  }
}

/**
 * Download an .srt file from a direct URL.
 */
async function downloadSrt(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/plain' },
      signal: AbortSignal.timeout(30000),
    })
    if (!res.ok) return null

    const text = await res.text()
    if (text.includes('-->') && text.length > 50) {
      return text
    }
    return null
  } catch (err) {
    console.error('[subtitlecat] Download failed:', err)
    return null
  }
}

/**
 * Fetch subtitles from subtitlecat, preferring the requested language.
 *
 * @param detailUrl  URL to the subtitle detail page
 * @param preferredLang  Language to prefer (default: "english")
 * @returns  SRT text or null
 */
export async function fetchSubtitlecatSrt(
  detailUrl: string,
  preferredLang: string = 'english'
): Promise<string | null> {
  const languages = await getSubtitlecatLanguages(detailUrl)
  if (!languages.length) return null

  // 1. Try to find exact language match
  const exactMatch = languages.find(l =>
    langMatches(l.langCode, preferredLang) || langMatches(l.lang, preferredLang)
  )
  if (exactMatch) {
    console.error(`[subtitlecat] Downloading ${exactMatch.lang} (${exactMatch.langCode}) from ${detailUrl}`)
    const text = await downloadSrt(exactMatch.url)
    if (text) return text
  }

  // 2. Fallback: try the source/original subtitle
  const source = languages.find(l => l.isSource)
  if (source && source !== exactMatch) {
    console.error(`[subtitlecat] Falling back to source: ${source.lang} (${source.langCode})`)
    const text = await downloadSrt(source.url)
    if (text) return text
  }

  // 3. Last resort: first available
  console.error(`[subtitlecat] Last resort: downloading first available (${languages[0].lang})`)
  return await downloadSrt(languages[0].url)
}

/**
 * Heuristic: does this subtitle text look like English?
 * Samples a spread of cues and requires a majority of cue text to be
 * mostly-ASCII with recognizable common English words. Catches mislabeled
 * uploads (Arabic/other scripts labeled "English").
 */
export function looksLikeEnglish(text: string): boolean {
  // Strip SRT structure: indices, timestamps, HTML tags
  const lines = text
    .split('\n')
    .map(l => l.trim())
    .filter(l =>
      l &&
      !/^\d+$/.test(l) &&
      !l.includes('-->') &&
      !/^<\/?[a-z][^>]*>/i.test(l)
    )
  if (!lines.length) return false
  // Sample up to 60 lines spread across the file
  const step = Math.max(1, Math.floor(lines.length / 60))
  const sample = lines.filter((_, i) => i % step === 0).slice(0, 60)
  const englishWords =
    /\b(the|and|you|to|of|is|it|that|in|for|was|on|are|with|as|his|her|they|be|at|one|have|this|from|or|had|by|but|what|were|we|when|your|can|said|there|all|not|don'?t|i'?m|get|just|like|so|no|him|she|he|i)\b/i
  let englishish = 0
  for (const line of sample) {
    // Printable ASCII letters/digits/punct dominate → likely Latin script
    const printable = line.replace(/[^\x20-\x7E]/g, '').length / line.length
    if (printable < 0.9) continue // non-Latin script (Arabic, CJK, etc.)
    if (englishWords.test(line)) englishish++
  }
  return englishish / sample.length >= 0.6
}

/**
 * Search subtitlecat for a movie title and return subtitle text.
 * Prefers English subtitles by default. Tries up to 3 search results.
 *
 * @param title  Movie title to search for
 * @param preferredLang  Preferred language (default: "english")
 */
export async function getSubtitlesFromSubtitlecat(
  title: string,
  preferredLang: string = 'english'
): Promise<string | null> {
  const results = await searchSubtitlecat(title)
  if (!results.length) return null

  // Sort results: prefer those with matching source language, then by language count
  const sorted = [...results].sort((a, b) => {
    const aMatch = a.sourceLang && langMatches(a.sourceLang, preferredLang) ? 0 : 1
    const bMatch = b.sourceLang && langMatches(b.sourceLang, preferredLang) ? 0 : 1
    if (aMatch !== bMatch) return aMatch - bMatch
    return (b.langCount || 0) - (a.langCount || 0)
  })

  for (const result of sorted.slice(0, 3)) {
    console.error(`[subtitlecat] Trying: "${result.name}" (source=${result.sourceLang}, langs=${result.langCount})`)
    const text = await fetchSubtitlecatSrt(result.url, preferredLang)
    if (text) {
      // Verify the text actually matches the preferred language — subtitlecat labels
      // uploads by claimed language, and some "English" uploads are mislabeled
      // (observed: an Arabic upload listed as English for The 40-Year-Old Virgin).
      // Non-matching text produces zero classifier hits downstream, silently.
      if (langMatches(preferredLang, 'english') && !looksLikeEnglish(text)) {
        console.error(`[subtitlecat] Rejected "${result.name}": labeled ${preferredLang} but text is not English — trying next result`)
        continue
      }
      console.error(`[subtitlecat] Got subtitles from "${result.name}" (${text.length} chars)`)
      return text
    }
  }

  console.error(`[subtitlecat] No subtitles found for "${title}" in ${preferredLang}`)
  return null
}
