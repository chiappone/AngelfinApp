'use client'

import { useState, useCallback, useRef, useEffect } from 'react'
import { useTheme } from 'next-themes'
import {
  Search, Download, Upload, Trash2, Edit3, ArrowLeft,
  ChevronRight, Eye, Moon, Sun, Filter, FileJson,
  CheckCircle2, Clock, Tag, Info, AlertCircle, Shield,
  Film, Tv, Layers, BarChart3, Plus, X, Sparkles, Loader2,
  LogIn, Settings, Library
} from 'lucide-react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import { LoginButton } from '@/components/login-button'
import { UserMenu } from '@/components/user-menu'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger
} from '@/components/ui/alert-dialog'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

// ─── Types ───────────────────────────────────────────────────────────────────

interface FilterEntry {
  start?: string | number
  end?: string | number
  start_time?: string | number
  end_time?: string | number
  type?: string
  description?: string
  action?: string
  category?: string
  [key: string]: unknown
}

interface FilterRecord {
  id: string
  movieId: string
  version: number
  label: string
  description: string | null
  filtersJson: string
  source: string
  isVerified: boolean
  downloads: number
  createdBy: string | null
  createdAt: string
  updatedAt: string
  movie?: MovieRecord
}

interface MovieRecord {
  id: string
  tmdbId: number | null
  imdbId: string | null
  title: string
  year: number | null
  posterPath: string | null
  overview: string | null
  mediaType: string
  filters: FilterRecord[]
  createdAt: string
  updatedAt: string
  _source?: 'tmdb'
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseTime(t: string | number | undefined): number {
  if (!t) return 0
  if (typeof t === 'number') return t
  const parts = t.split(':').map(Number)
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  const n = parseFloat(t)
  return isNaN(n) ? 0 : n
}

function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function filterStats(entries: FilterEntry[]) {
  const categories: Record<string, number> = {}
  const actions: Record<string, number> = {}
  for (const e of entries) {
    const cat = e.category || e.type || 'Unknown'
    categories[cat] = (categories[cat] || 0) + 1
    const act = e.action || 'skip'
    actions[act] = (actions[act] || 0) + 1
  }
  return { total: entries.length, categories, actions }
}

function posterUrl(posterPath: string | null): string | null {
  if (!posterPath) return null
  if (posterPath.startsWith('http')) return posterPath
  return `https://image.tmdb.org/t/p/w342${posterPath}`
}

// ─── Auth Section (header) ─────────────────────────────────────────────────

function AuthSection() {
  const { data: session, status } = useSession()
  if (status === 'loading' || session) return null
  return <LoginButton />
}

// ─── Sidebar (Seerr-style) ───────────────────────────────────────────────────

function Sidebar({ view, onHome }: { view: 'home' | 'detail'; onHome: () => void }) {
  const router = useRouter()
  const items = [
    { icon: Film, label: 'Discover', active: view === 'home', action: onHome },
    { icon: Settings, label: 'Settings', active: false, action: () => router.push('/settings') },
  ]
  return (
    <aside className="hidden md:flex fixed left-0 top-0 bottom-0 w-56 z-40 flex-col border-r bg-card/60 backdrop-blur-sm pt-14">
      <nav className="flex-1 px-3 py-4 space-y-1">
        <div className="flex items-center gap-2 px-3 pb-4">
          <img src="/logo.jpg" alt="AngelFin" className="w-8 h-8 rounded-lg object-cover" />
          <span className="font-bold text-base tracking-tight">Angel<span className="text-primary">Fin</span></span>
        </div>
        {items.map(item => (
          <button
            key={item.label}
            onClick={item.action}
            className={`w-full flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors ${
              item.active
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <item.icon className="h-4 w-4" />
            {item.label}
          </button>
        ))}
      </nav>
      <div className="px-6 py-4 text-xs text-muted-foreground border-t">
        <span className="flex items-center gap-1"><Layers className="h-3 w-3" /> Manage. Share. Filter.</span>
      </div>
    </aside>
  )
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function Home() {
  const router = useRouter()
  const { theme, setTheme } = useTheme()
  const { status: sessionStatus } = useSession()
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const [searchQuery, setSearchQuery] = useState('')
  const [library, setLibrary] = useState<MovieRecord[]>([])
  const signedIn = sessionStatus === 'authenticated'

  useEffect(() => {
    if (!signedIn) { setLibrary([]); return }
    fetch('/api/movies/library')
      .then(r => r.ok ? r.json() : [])
      .then(setLibrary)
      .catch(() => {})
  }, [signedIn])
  const [searchResults, setSearchResults] = useState<MovieRecord[]>([])
  const [selectedMovie, setSelectedMovie] = useState<MovieRecord | null>(null)
  const [view, setView] = useState<'home' | 'detail'>('home')
  const [loading, setLoading] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [viewerFilter, setViewerFilter] = useState<FilterRecord | null>(null)
  const [editFilter, setEditFilter] = useState<FilterRecord | null>(null)

  // Upload state
  const [uploadJson, setUploadJson] = useState('')
  const [uploadLabel, setUploadLabel] = useState('')
  const [uploadDescription, setUploadDescription] = useState('')
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploadError, setUploadError] = useState('')
  const [uploadSubmitting, setUploadSubmitting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Edit state
  const [editJson, setEditJson] = useState('')
  const [editLabel, setEditLabel] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editSubmitting, setEditSubmitting] = useState(false)

  // Generate filter state
  const [generateOpen, setGenerateOpen] = useState(false)
  const [generateCategories, setGenerateCategories] = useState<string[]>([])
  const [generateSubtitleFile, setGenerateSubtitleFile] = useState<File | null>(null)
  const [generating, setGenerating] = useState(false)
  const [generateProgress, setGenerateProgress] = useState('')
  const [generateResult, setGenerateResult] = useState<{ total: number; stats: Record<string, number> } | null>(null)
  const [generateError, setGenerateError] = useState('')
  const generateFileRef = useRef<HTMLInputElement>(null)

  const searchMovies = useCallback(async () => {
    if (!searchQuery.trim()) return
    setLoading(true)
    try {
      const res = await fetch(`/api/movies/search?q=${encodeURIComponent(searchQuery)}`)
      if (res.ok) {
        const data = await res.json()
        setSearchResults(data)
      }
    } catch (err) {
      console.error('Search error:', err)
    } finally {
      setLoading(false)
    }
  }, [searchQuery])

  const addMovie = async (movie: MovieRecord) => {
    const res = await fetch('/api/movies/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tmdbId: movie.tmdbId,
        title: movie.title,
        year: movie.year,
        posterPath: movie.posterPath,
        overview: movie.overview,
        mediaType: movie.mediaType,
        imdbId: movie.imdbId,
      }),
    })
    if (res.ok) {
      const saved = await res.json()
      setSearchResults(prev =>
        prev.map(m => m.tmdbId === movie.tmdbId && m._source === 'tmdb' ? saved : m)
      )
    }
  }

  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') searchMovies()
  }

  const selectMovie = async (movie: MovieRecord) => {
    // If movie is from TMDb and not in DB yet, add it first
    if (movie._source === 'tmdb' && !movie.id.startsWith('c')) {
      try {
        const res = await fetch('/api/movies/add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tmdbId: movie.tmdbId,
            title: movie.title,
            year: movie.year,
            posterPath: movie.posterPath,
            overview: movie.overview,
            mediaType: movie.mediaType,
            imdbId: movie.imdbId,
          }),
        })
        if (res.ok) {
          const saved = await res.json()
          setSelectedMovie(saved)
          setSearchResults(prev =>
            prev.map(m => m.tmdbId === movie.tmdbId ? saved : m)
          )
          setView('detail')
          return
        }
      } catch { /* fall through */ }
    }
    try {
      const res = await fetch(`/api/movies/${movie.id}`)
      if (res.ok) {
        const data = await res.json()
        setSelectedMovie(data)
      }
    } catch {
      setSelectedMovie(movie)
    }
    setView('detail')
  }

  const goBack = () => {
    setView('home')
    setSelectedMovie(null)
    setViewerFilter(null)
  }

  const refreshMovie = async () => {
    if (!selectedMovie) return
    try {
      const res = await fetch(`/api/movies/${selectedMovie.id}`)
      if (res.ok) setSelectedMovie(await res.json())
    } catch { /* noop */ }
  }

  const deployFilter = async (filterId: string) => {
    try {
      const res = await fetch(`/api/filters/${filterId}/deploy`, { method: 'POST' })
      if (res.ok) {
        const data = await res.json()
        alert(`Deployed to Jellyfin! (${data.entries} entries written)`) // TODO: replace with toast
      } else {
        const data = await res.json()
        alert(`Deploy failed: ${data.error}`)
      }
    } catch (err) {
      console.error('Deploy error:', err)
      alert('Deploy failed: network error')
    }
  }

  const deleteFilter = async (filterId: string) => {
    try {
      const res = await fetch(`/api/filters/${filterId}`, { method: 'DELETE' })
      if (res.ok) await refreshMovie()
    } catch (err) {
      console.error('Delete error:', err)
    }
  }

  const deleteMovie = async () => {
    if (!selectedMovie) return
    try {
      const res = await fetch(`/api/movies/${selectedMovie.id}`, { method: 'DELETE' })
      if (res.ok) goBack()
    } catch (err) {
      console.error('Delete movie error:', err)
    }
  }

  const downloadFilter = (filterId: string) => {
    window.open(`/api/filters/${filterId}/download`, '_blank')
  }

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadFile(file)
    const reader = new FileReader()
    reader.onload = () => {
      setUploadJson(reader.result as string)
    }
    reader.readAsText(file)
  }

  const submitUpload = async () => {
    if (!selectedMovie) return
    setUploadError('')
    if (!uploadLabel.trim()) { setUploadError('Label is required'); return }
    if (!uploadJson.trim()) { setUploadError('Filter JSON is required'); return }

    try {
      JSON.parse(uploadJson)
    } catch {
      setUploadError('Invalid JSON')
      return
    }

    setUploadSubmitting(true)
    try {
      const res = await fetch(`/api/movies/${selectedMovie.id}/filters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: uploadLabel,
          description: uploadDescription,
          filtersJson: uploadJson,
          source: 'user',
        }),
      })
      if (res.ok) {
        await refreshMovie()
        setUploadOpen(false)
        setUploadJson('')
        setUploadLabel('')
        setUploadDescription('')
        setUploadFile(null)
      } else {
        const err = await res.json()
        setUploadError(err.error || 'Upload failed')
      }
    } catch {
      setUploadError('Network error')
    } finally {
      setUploadSubmitting(false)
    }
  }

  const openEdit = (filter: FilterRecord) => {
    setEditFilter(filter)
    setEditLabel(filter.label)
    setEditDescription(filter.description || '')
    setEditJson(filter.filtersJson)
  }

  const submitEdit = async () => {
    if (!editFilter) return
    setEditSubmitting(true)
    try {
      const res = await fetch(`/api/filters/${editFilter.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: editLabel,
          description: editDescription,
          filtersJson: editJson,
        }),
      })
      if (res.ok) {
        await refreshMovie()
        setEditFilter(null)
      }
    } catch {
      // noop
    } finally {
      setEditSubmitting(false)
    }
  }

  const toggleGenerateCategory = (cat: string) => {
    setGenerateCategories(prev =>
      prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]
    )
  }

  const handleGenerateFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) setGenerateSubtitleFile(file)
  }

  const submitGenerate = async () => {
    if (!selectedMovie) return
    if (!generateCategories.length) { setGenerateError('Select at least one category'); return }
    setGenerateError('')
    setGenerating(true)
    setGenerateProgress('Starting...')
    setGenerateResult(null)

    try {
      let subtitleText: string | undefined
      if (generateSubtitleFile) {
        subtitleText = await generateSubtitleFile.text()
      }

      const res = await fetch(`/api/movies/${selectedMovie.id}/generate-filter`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categories: generateCategories, subtitleText }),
      })

      const data = await res.json()
      if (!res.ok) {
        setGenerateError(data.error || 'Generation failed')
        return
      }

      if (res.status === 202 && data.jobId) {
        // Async job started — poll until done/error.
        const movieId = selectedMovie.id
        for (;;) {
          await new Promise(r => setTimeout(r, 3000))
          const stRes = await fetch(`/api/movies/${movieId}/generate-status`)
          if (!stRes.ok) { setGenerateError('Lost connection to the server while generating.'); return }
          const st = await stRes.json()
          if (st.stage) setGenerateProgress(`${st.stage}...`)
          if (st.status === 'done') {
            setGenerateResult({ total: st.result.totalEntries, stats: st.result.stats })
            await refreshMovie()
            return
          }
          if (st.status === 'error') {
            setGenerateError(st.error || 'Generation failed')
            return
          }
          if (st.status === 'idle') {
            setGenerateError('Generation job was lost (server restarted). Please try again.')
            return
          }
        }
      } else if (res.ok) {
        setGenerateResult({ total: data.totalEntries, stats: data.stats })
        await refreshMovie()
      } else {
        setGenerateError(data.error || 'Generation failed')
      }
    } catch (err) {
      setGenerateError('Network error')
    } finally {
      setGenerating(false)
      setGenerateProgress('')
    }
  }

  const closeGenerateDialog = () => {
    setGenerateOpen(false)
    setGenerateCategories([])
    setGenerateSubtitleFile(null)
    setGenerateError('')
    setGenerateResult(null)
    setGenerateProgress('')
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  return (
    <TooltipProvider>
      <div className="min-h-screen flex flex-col bg-background">
        <Sidebar view={view} onHome={goBack} />
        {/* Header */}
        <header className="sticky top-0 z-50 border-b bg-background/80 backdrop-blur-sm md:pl-56">
          <div className="px-4 sm:px-8 lg:px-12">
            <div className="flex items-center justify-between h-14">
              <div className="flex items-center gap-2">
                {view === 'detail' && (
                  <Button variant="ghost" size="icon" onClick={goBack}>
                    <ArrowLeft className="h-4 w-4" />
                  </Button>
                )}
                <div className="flex items-center gap-2">
                  <img src="/logo.jpg" alt="AngelFin" className="w-9 h-9 rounded-lg object-cover" />
                  <span className="font-bold text-lg tracking-tight">Angel<span className="text-primary">Fin</span></span>
                </div>
              </div>
              {view === 'home' && (
                <div className="flex-1 max-w-md mx-8">
                  <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Search movies..."
                      className="pl-9"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={handleSearchKeyDown}
                    />
                  </div>
                  <Button size="icon" onClick={searchMovies} disabled={loading}>
                    {loading ? <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <Search className="h-4 w-4" />}
                  </Button>
                </div>
                </div>
              )}
              <div className="flex items-center gap-2">
                <UserMenu />
                <AuthSection />
                <Button variant="ghost" size="icon" onClick={() => router.push('/settings')}>
                  <Settings className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                  {mounted && (theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />)}
                </Button>
              </div>
            </div>
          </div>
        </header>

        {/* Main */}
        <main className="flex-1 md:pl-56 w-full">
          <div className="px-4 sm:px-8 lg:px-12 py-6">
          {view === 'home' ? (
            <HomePage
              loading={loading}
              searchResults={searchResults}
              searchQuery={searchQuery}
              onSearch={searchMovies}
              onSelectMovie={selectMovie}
              onAddMovie={addMovie}
              library={library}
            />
          ) : selectedMovie ? (
            <MovieDetailPage
              movie={selectedMovie}
              viewerFilter={viewerFilter}
              onBack={goBack}
              onDeleteFilter={deleteFilter}
              onDeployFilter={deployFilter}
              onDeleteMovie={deleteMovie}
              onDownload={downloadFilter}
              onViewFilter={setViewerFilter}
              onUploadOpen={() => setUploadOpen(true)}
              onEdit={openEdit}
              onGenerateOpen={() => setGenerateOpen(true)}
            />
          ) : null}
          </div>
        </main>

        {/* Upload Dialog */}
        <Dialog open={uploadOpen} onOpenChange={(open) => { setUploadOpen(open); if (!open) { setUploadJson(''); setUploadLabel(''); setUploadDescription(''); setUploadFile(null); setUploadError('') } }}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Upload className="h-5 w-5" /> Upload Filter</DialogTitle>
              <DialogDescription>
                Upload a filter JSON file for {selectedMovie?.title}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label htmlFor="upload-label">Label *</Label>
                <Input
                  id="upload-label"
                  placeholder="e.g. Family Friendly, TV-14"
                  value={uploadLabel}
                  onChange={(e) => setUploadLabel(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="upload-desc">Description</Label>
                <Input
                  id="upload-desc"
                  placeholder="Optional description"
                  value={uploadDescription}
                  onChange={(e) => setUploadDescription(e.target.value)}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <Label>Filter JSON *</Label>
                  <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                    <FileJson className="h-3.5 w-3.5 mr-1" /> Upload File
                  </Button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={handleFileUpload}
                  />
                </div>
                <Textarea
                  placeholder='{"title": "Movie Title", "filters": [...]}'
                  className="min-h-[200px] font-mono text-sm"
                  value={uploadJson}
                  onChange={(e) => setUploadJson(e.target.value)}
                />
                {uploadFile && (
                  <p className="text-xs text-muted-foreground mt-1">File: {uploadFile.name}</p>
                )}
              </div>
              {uploadError && (
                <div className="flex items-center gap-2 text-destructive text-sm">
                  <AlertCircle className="h-4 w-4" />
                  {uploadError}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setUploadOpen(false)}>Cancel</Button>
              <Button onClick={submitUpload} disabled={uploadSubmitting}>
                {uploadSubmitting ? 'Uploading...' : 'Upload'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Edit Dialog */}
        <Dialog open={!!editFilter} onOpenChange={(open) => { if (!open) setEditFilter(null) }}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Edit3 className="h-5 w-5" /> Edit Filter</DialogTitle>
              <DialogDescription>Edit filter: {editFilter?.label}</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label htmlFor="edit-label">Label</Label>
                <Input
                  id="edit-label"
                  value={editLabel}
                  onChange={(e) => setEditLabel(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="edit-desc">Description</Label>
                <Input
                  id="edit-desc"
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                />
              </div>
              <div>
                <Label>Filter JSON</Label>
                <Textarea
                  className="min-h-[200px] font-mono text-sm"
                  value={editJson}
                  onChange={(e) => setEditJson(e.target.value)}
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditFilter(null)}>Cancel</Button>
              <Button onClick={submitEdit} disabled={editSubmitting}>
                {editSubmitting ? 'Saving...' : 'Save'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Filter Viewer Dialog */}
        <Dialog open={!!viewerFilter} onOpenChange={(open) => { if (!open) setViewerFilter(null) }}>
          <DialogContent className="max-w-5xl w-[95vw] max-h-[92vh]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Eye className="h-5 w-5" /> {viewerFilter?.label}</DialogTitle>
              <DialogDescription>{viewerFilter?.description || 'Filter preview'}</DialogDescription>
            </DialogHeader>
            {viewerFilter && <FilterViewer filter={viewerFilter} />}
          </DialogContent>
        </Dialog>

        {/* Generate Filter Dialog */}
        <Dialog open={generateOpen} onOpenChange={(open) => { if (!open) closeGenerateDialog() }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Sparkles className="h-5 w-5" /> Generate Filter</DialogTitle>
              <DialogDescription>
                AI-generate a content filter for {selectedMovie?.title} from subtitles
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Categories</Label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'profanity', label: 'Profanity & Language', desc: 'Wordlist-based' },
                    { id: 'violence', label: 'Violence & Gore', desc: 'LLM-based' },
                    { id: 'sexNudity', label: 'Sex & Nudity', desc: 'LLM-based' },
                    { id: 'hate', label: 'Hate Speech', desc: 'LLM-based' },
                  ].map(cat => (
                    <label
                      key={cat.id}
                      className={`flex items-start gap-2 rounded-lg border p-3 cursor-pointer transition-colors ${
                        generateCategories.includes(cat.id)
                          ? 'border-primary bg-primary/5'
                          : 'border-muted hover:border-muted-foreground/30'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={generateCategories.includes(cat.id)}
                        onChange={() => toggleGenerateCategory(cat.id)}
                        disabled={generating}
                        className="mt-0.5"
                      />
                      <div>
                        <div className="text-sm font-medium">{cat.label}</div>
                        <div className="text-xs text-muted-foreground">{cat.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <Label>Subtitle File (optional)</Label>
                <p className="text-xs text-muted-foreground mb-1.5">
                  Leave empty to auto-fetch from Jellyfin
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => generateFileRef.current?.click()}
                    disabled={generating}
                  >
                    <Upload className="h-3.5 w-3.5 mr-1" />
                    {generateSubtitleFile ? generateSubtitleFile.name : 'Upload .srt / .vtt'}
                  </Button>
                  {generateSubtitleFile && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setGenerateSubtitleFile(null)}
                      disabled={generating}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <input
                    ref={generateFileRef}
                    type="file"
                    accept=".srt,.vtt"
                    className="hidden"
                    onChange={handleGenerateFileChange}
                  />
                </div>
              </div>
              {generateError && (
                <div className="flex items-center gap-2 text-destructive text-sm">
                  <AlertCircle className="h-4 w-4" />
                  {generateError}
                </div>
              )}
              {generating && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {generateProgress}
                </div>
              )}
              {generateResult && (
                <div className="rounded-lg bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 p-3 space-y-1">
                  <div className="text-sm font-medium text-green-800 dark:text-green-300">
                    Generated {generateResult.total} filter entries
                  </div>
                  {Object.entries(generateResult.stats).map(([cat, count]) => (
                    <div key={cat} className="text-xs text-green-700 dark:text-green-400">
                      {cat}: {count} entries
                    </div>
                  ))}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={closeGenerateDialog} disabled={generating}>Cancel</Button>
              <Button
                onClick={submitGenerate}
                disabled={generating || !generateCategories.length}
              >
                {generating ? (
                  <><Loader2 className="h-4 w-4 mr-1 animate-spin" /> Generating...</>
                ) : (
                  <><Sparkles className="h-4 w-4 mr-1" /> Generate</>
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Footer */}
        <footer className="border-t py-4 mt-auto">
          <div className="px-4 sm:px-8 lg:px-12 flex items-center justify-between text-xs text-muted-foreground">
            <span>Angelfin Content Filter Manager</span>
            <span className="flex items-center gap-1">
              <Layers className="h-3 w-3" /> Manage. Share. Filter.
            </span>
          </div>
        </footer>
      </div>
    </TooltipProvider>
  )
}

// ─── Home Page ───────────────────────────────────────────────────────────────

function HomePage({
  loading,
  searchResults,
  searchQuery,
  onSearch,
  onSelectMovie,
  onAddMovie,
  library,
}: {
  loading: boolean
  searchResults: MovieRecord[]
  searchQuery: string
  onSearch: () => void
  onSelectMovie: (m: MovieRecord) => void
  onAddMovie: (m: MovieRecord) => void
  library: MovieRecord[]
}) {
  return (
    <div>
      {/* Hero — compact now that sidebar anchors navigation */}
      {!searchQuery && (
        <div className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight">Discover</h1>
          <p className="text-muted-foreground mt-1">
            Search movies, manage content filters, and deploy them to Jellyfin.
          </p>
        </div>
      )}

      {/* Library — horizontal poster row, Seerr-style */}
      {!searchQuery && library.length > 0 && (
        <section className="mb-10">
          <div className="flex items-center gap-2 mb-4">
            <Library className="h-5 w-5 text-muted-foreground" />
            <h2 className="text-lg font-semibold">Your Filtered Media</h2>
            <Badge variant="secondary" className="text-xs">{library.length}</Badge>
          </div>
          <div className="flex gap-4 overflow-x-auto pb-3 -mx-1 px-1 snap-x">
            {library.map((movie) => (
              <PosterCard key={movie.id} movie={movie} onSelect={() => onSelectMovie(movie)} />
            ))}
          </div>
        </section>
      )}

      {/* Results */}
      {searchQuery && (
        <div>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold">
              {loading
                ? 'Searching...'
                : `${searchResults.length} result${searchResults.length !== 1 ? 's' : ''}`}
            </h2>
            <Button variant="outline" size="sm" onClick={onSearch} disabled={loading}>
              {loading ? (
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              ) : (
                <Search className="h-4 w-4" />
              )}
            </Button>
          </div>
          {loading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[...Array(3)].map((_, i) => (
                <Card key={i}>
                  <CardContent className="p-4">
                    <div className="flex gap-3">
                      <Skeleton className="w-20 h-28 rounded" />
                      <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-3 w-1/2" />
                        <Skeleton className="h-3 w-1/3" />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : searchResults.length === 0 ? (
            <Card>
              <CardContent className="p-8 text-center">
                <Film className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
                <p className="text-muted-foreground">No movies found matching your search.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="flex flex-wrap gap-4">
              {searchResults.map((movie) => (
                <PosterCard key={movie.tmdbId || movie.id} movie={movie} onSelect={() => onSelectMovie(movie)} onAdd={movie._source === 'tmdb' ? () => onAddMovie(movie) : undefined} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Poster Card (Seerr-style vertical poster with hover overlay) ───────────

function PosterCard({ movie, onSelect, onAdd }: { movie: MovieRecord; onSelect: () => void; onAdd?: () => void }) {
  const poster = posterUrl(movie.posterPath)
  const filterCount = movie.filters?.length ?? 0
  const [adding, setAdding] = useState(false)
  const handleAdd = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setAdding(true)
    await onAdd?.()
    setAdding(false)
  }
  return (
    <div
      className="group relative flex-shrink-0 w-[150px] sm:w-[170px] cursor-pointer snap-start"
      onClick={onSelect}
    >
      <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-muted shadow-md ring-1 ring-border/50 transition-all duration-200 group-hover:ring-2 group-hover:ring-primary group-hover:shadow-xl group-hover:-translate-y-1">
        {poster ? (
          <img
            src={poster}
            alt={movie.title}
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            {movie.mediaType === 'series' ? <Tv className="h-8 w-8 text-muted-foreground" /> : <Film className="h-8 w-8 text-muted-foreground" />}
          </div>
        )}
        {/* filter count badge */}
        {filterCount > 0 && (
          <div className="absolute top-2 left-2 flex items-center gap-1 rounded-md bg-black/70 backdrop-blur px-1.5 py-0.5 text-[11px] font-medium text-white">
            <Shield className="h-3 w-3 text-green-400" /> {filterCount}
          </div>
        )}
        {/* media type tag */}
        <div className="absolute top-2 right-2 rounded-md bg-black/70 backdrop-blur px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white uppercase">
          {movie.mediaType === 'series' ? 'Series' : 'Movie'}
        </div>
        {/* hover overlay with add button */}
        {onAdd && (
          <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <Button size="sm" onClick={handleAdd} disabled={adding}>
              <Plus className="h-3.5 w-3.5 mr-1" />
              {adding ? 'Adding...' : 'Add to Library'}
            </Button>
          </div>
        )}
      </div>
      <div className="mt-2 px-0.5">
        <h3 className="text-sm font-medium truncate group-hover:text-primary transition-colors">{movie.title}</h3>
        <p className="text-xs text-muted-foreground">
          {movie.year || '—'}
          {filterCount > 0 && ` · ${filterCount} filter${filterCount !== 1 ? 's' : ''}`}
        </p>
      </div>
    </div>
  )
}

// ─── Movie Card ─────────────────────────────────────────────────────────────

function MovieCard({ movie, onSelect, onAdd }: { movie: MovieRecord; onSelect: () => void; onAdd?: () => void }) {
  const poster = posterUrl(movie.posterPath)
  const [adding, setAdding] = useState(false)
  const handleAdd = async () => {
    setAdding(true)
    await onAdd?.()
    setAdding(false)
  }
  return (
    <Card
      className="cursor-pointer hover:shadow-md transition-shadow group"
      onClick={onSelect}
    >
      <CardContent className="p-4">
        <div className="flex gap-3">
          {poster ? (
            <img
              src={poster}
              alt={movie.title}
              className="w-20 h-28 rounded object-cover flex-shrink-0"
            />
          ) : (
            <div className="w-20 h-28 rounded bg-muted flex items-center justify-center flex-shrink-0">
              {movie.mediaType === 'series' ? <Tv className="h-6 w-6 text-muted-foreground" /> : <Film className="h-6 w-6 text-muted-foreground" />}
            </div>
          )}
          <div className="flex-1 min-w-0">
            <h3 className="font-semibold truncate group-hover:text-primary transition-colors">{movie.title}</h3>
            <div className="flex items-center gap-2 mt-1">
              {movie.year && <span className="text-sm text-muted-foreground">{movie.year}</span>}
              {movie.imdbId && (
                <Badge variant="secondary" className="text-xs">IMDB</Badge>
              )}
              {movie.tmdbId && (
                <Badge variant="secondary" className="text-xs">TMDB</Badge>
              )}
              {movie._source === 'tmdb' && (!movie.id || !movie.id.startsWith('c')) && (
                <Badge variant="outline" className="text-xs text-amber-500 border-amber-500">New</Badge>
              )}
            </div>
            <div className="flex items-center gap-1 mt-2 text-sm text-muted-foreground">
              <Filter className="h-3.5 w-3.5" />
              {movie.filters.length} filter{movie.filters.length !== 1 ? 's' : ''}
            </div>
            {onAdd && (
              <Button
                size="sm"
                className="mt-2"
                onClick={(e) => { e.stopPropagation(); handleAdd() }}
                disabled={adding}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                {adding ? 'Adding...' : 'Add to Library'}
              </Button>
            )}
          </div>
          <ChevronRight className="h-4 w-4 text-muted-foreground self-center opacity-0 group-hover:opacity-100 transition-opacity" />
        </div>
      </CardContent>
    </Card>
  )
}

// ─── Movie Detail Page ───────────────────────────────────────────────────────

function MovieDetailPage({
  movie,
  viewerFilter,
  onBack,
  onDeleteFilter,
  onDeployFilter,
  onDeleteMovie,
  onDownload,
  onViewFilter,
  onUploadOpen,
  onEdit,
  onGenerateOpen,
}: {
  movie: MovieRecord
  viewerFilter: FilterRecord | null
  onBack: () => void
  onDeleteFilter: (id: string) => void
  onDeployFilter: (id: string) => void
  onDeleteMovie: () => void
  onDownload: (id: string) => void
  onViewFilter: (f: FilterRecord) => void
  onUploadOpen: () => void
  onEdit: (f: FilterRecord) => void
  onGenerateOpen: () => void
}) {
  const poster = posterUrl(movie.posterPath)
  return (
    <div className="space-y-6">
      {/* Movie Header */}
      <Card>
        <CardContent className="p-6">
          <div className="flex flex-col sm:flex-row gap-6">
            {poster ? (
              <img
                src={poster}
                alt={movie.title}
                className="w-32 h-48 rounded-lg object-cover flex-shrink-0 shadow-md"
              />
            ) : (
              <div className="w-32 h-48 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
                {movie.mediaType === 'series' ? <Tv className="h-12 w-12 text-muted-foreground" /> : <Film className="h-12 w-12 text-muted-foreground" />}
              </div>
            )}
            <div className="flex-1">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold">{movie.title}</h1>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    {movie.year && <span className="text-muted-foreground">{movie.year}</span>}
                    <Badge variant="secondary">{movie.mediaType}</Badge>
                  </div>
                </div>
                <div className="flex gap-2 flex-shrink-0">
                  <Button variant="outline" size="sm" onClick={onGenerateOpen}>
                    <Sparkles className="h-4 w-4 mr-1" /> Generate
                  </Button>
                  <Button variant="outline" size="sm" onClick={onUploadOpen}>
                    <Plus className="h-4 w-4 mr-1" /> Add Filter
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="outline" size="sm" className="text-destructive hover:text-destructive">
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete Movie</AlertDialogTitle>
                        <AlertDialogDescription>
                          This will delete &quot;{movie.title}&quot; and all its filters. This action cannot be undone.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={onDeleteMovie} className="bg-destructive text-white hover:bg-destructive/90">Delete</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </div>
              {movie.overview && (
                <p className="text-sm text-muted-foreground mt-3">{movie.overview}</p>
              )}
              <Separator className="my-3" />
              <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                {movie.tmdbId && (
                  <div className="flex items-center gap-1">
                    <Tag className="h-3 w-3" /> TMDB: {movie.tmdbId}
                  </div>
                )}
                {movie.imdbId && (
                  <div className="flex items-center gap-1">
                    <Tag className="h-3 w-3" /> IMDB: {movie.imdbId}
                  </div>
                )}
                <div className="flex items-center gap-1">
                  <Layers className="h-3 w-3" /> {movie.filters.length} filter{movie.filters.length !== 1 ? 's' : ''}
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Filters List */}
      {movie.filters.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center">
            <Filter className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
            <h3 className="font-semibold mb-1">No Filters Yet</h3>
            <p className="text-sm text-muted-foreground mb-4">
              Upload a filter JSON file to get started.
            </p>
            <Button onClick={onUploadOpen}>
              <Upload className="h-4 w-4 mr-2" /> Upload Filter
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Filter className="h-5 w-5" /> Filters ({movie.filters.length})
          </h2>
          {movie.filters.map((filter) => (
            <FilterCard
              key={filter.id}
              filter={filter}
              onDownload={() => onDownload(filter.id)}
              onView={() => onViewFilter(filter)}
              onEdit={() => onEdit(filter)}
              onDeploy={() => onDeployFilter(filter.id)}
              onDelete={() => onDeleteFilter(filter.id)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Filter Card ─────────────────────────────────────────────────────────────

function FilterCard({
  filter,
  onDownload,
  onView,
  onEdit,
  onDeploy,
  onDelete,
}: {
  filter: FilterRecord
  onDownload: () => void
  onView: () => void
  onEdit: () => void
  onDeploy: () => void
  onDelete: () => void
}) {
  let entryCount = 0
  try {
    const parsed = JSON.parse(filter.filtersJson)
    const entries = parsed.filters || parsed.segments || parsed.items || []
    entryCount = Array.isArray(entries) ? entries.length : 0
  } catch { /* noop */ }

  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-semibold">{filter.label}</h3>
              {filter.isVerified && (
                <Badge variant="default" className="bg-green-600 hover:bg-green-600 text-white text-xs">
                  <CheckCircle2 className="h-3 w-3 mr-0.5" /> Verified
                </Badge>
              )}
              <Badge variant="secondary" className="text-xs">{filter.source}</Badge>
              <Badge variant="outline" className="text-xs">v{filter.version}</Badge>
            </div>
            {filter.description && (
              <p className="text-sm text-muted-foreground mt-1">{filter.description}</p>
            )}
            <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1"><Layers className="h-3 w-3" /> {entryCount} entries</span>
              <span className="flex items-center gap-1"><Download className="h-3 w-3" /> {filter.downloads} downloads</span>
              <span className="flex items-center gap-1"><Clock className="h-3 w-3" /> {new Date(filter.updatedAt).toLocaleDateString()}</span>
            </div>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" onClick={onView}>
                  <Eye className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>View</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" onClick={onDeploy}>
                  <Upload className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Deploy to Jellyfin</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" onClick={onDownload}>
                  <Download className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Download</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" onClick={onEdit}>
                  <Edit3 className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Edit</TooltipContent>
            </Tooltip>
            <AlertDialog>
              <Tooltip>
                <TooltipTrigger asChild>
                  <AlertDialogTrigger asChild>
                    <Button variant="ghost" size="icon" className="text-destructive hover:text-destructive">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </AlertDialogTrigger>
                </TooltipTrigger>
                <TooltipContent>Delete</TooltipContent>
              </Tooltip>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete Filter</AlertDialogTitle>
                  <AlertDialogDescription>
                    Delete &quot;{filter.label}&quot;? This cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={async () => { await onDelete() }} className="bg-destructive text-white hover:bg-destructive/90">Delete</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

// ─── Filter Viewer ──────────────────────────────────────────────────────────

function FilterViewer({ filter }: { filter: FilterRecord }) {
  let parsed: Record<string, unknown> = {}
  let entries: FilterEntry[] = []

  try {
    parsed = JSON.parse(filter.filtersJson)
    const raw = parsed.filters || parsed.segments || parsed.items || parsed
    entries = Array.isArray(raw) ? raw : []
  } catch { /* noop */ }

  const stats = filterStats(entries)

  // Find total duration from entries
  let maxTime = 0
  for (const e of entries) {
    const end = parseTime(e.endMs ?? e.end ?? e.end_time) / 1000
    if (end > maxTime) maxTime = end
  }

  return (
    <Tabs defaultValue="timeline" className="max-h-[72vh] overflow-y-auto">
      <TabsList>
        <TabsTrigger value="timeline">Timeline</TabsTrigger>
        <TabsTrigger value="stats">Stats</TabsTrigger>
        <TabsTrigger value="json">Raw JSON</TabsTrigger>
      </TabsList>

      <TabsContent value="timeline" className="mt-4">
        {entries.length === 0 ? (
          <p className="text-muted-foreground text-center py-8">No filter entries to display.</p>
        ) : (
          <div className="space-y-3">
            {/* Timeline bar */}
            <div className="relative h-6 bg-muted rounded overflow-hidden">
              {entries.slice(0, 100).map((e, i) => {
                const start = parseTime(e.startMs ?? e.start ?? e.start_time) / 1000
                const end = parseTime(e.endMs ?? e.end ?? e.end_time) / 1000
                if (maxTime === 0) return null
                const left = (start / maxTime) * 100
                const width = Math.max(0.5, ((end - start) / maxTime) * 100)
                const category = e.category || 'misc'
                const color =
                  category === 'language' ? 'bg-blue-500' :
                  category === 'sexNudity' ? 'bg-pink-500' :
                  category === 'violence' ? 'bg-red-500' :
                  category === 'hate' ? 'bg-orange-500' :
                  'bg-gray-500'
                return (
                  <div
                    key={i}
                    className={`absolute top-0 h-full ${color} opacity-70 rounded-sm`}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    title={`${category}: ${formatTime(start)} - ${formatTime(end)}${e.label ? ` — ${e.label}` : ''}`}
                  />
                )
              })}
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>0:00</span>
              <span>{formatTime(maxTime)}</span>
            </div>

            {/* Legend */}
            <div className="flex gap-4 text-xs">
              <span className="flex items-center gap-1"><div className="w-3 h-3 bg-blue-500 rounded-sm" /> Language</span>
              <span className="flex items-center gap-1"><div className="w-3 h-3 bg-pink-500 rounded-sm" /> Sex & Nudity</span>
              <span className="flex items-center gap-1"><div className="w-3 h-3 bg-red-500 rounded-sm" /> Violence</span>
              <span className="flex items-center gap-1"><div className="w-3 h-3 bg-orange-500 rounded-sm" /> Hate</span>
            </div>

            {/* Entries list */}
            <ScrollArea className="h-80">
              <div className="space-y-1">
                {entries.slice(0, 200).map((e, i) => {
                  const start = parseTime(e.startMs ?? e.start ?? e.start_time) / 1000
                  const end = parseTime(e.endMs ?? e.end ?? e.end_time) / 1000
                  const category = e.category || 'misc'
                  const catColor =
                    category === 'language' ? 'bg-blue-500' :
                    category === 'sexNudity' ? 'bg-pink-500' :
                    category === 'violence' ? 'bg-red-500' :
                    category === 'hate' ? 'bg-orange-500' :
                    'bg-gray-500'
                  const catLabel = category === 'sexNudity' ? 'Sex & Nudity' : category.charAt(0).toUpperCase() + category.slice(1)
                  return (
                    <div key={i} className="flex items-center gap-3 text-sm py-1 px-2 rounded hover:bg-muted/50">
                      <span className="text-muted-foreground w-20 font-mono text-xs">
                        {formatTime(start)} - {formatTime(end)}
                      </span>
                      <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: catColor.includes('blue') ? '#3b82f6' : catColor.includes('pink') ? '#ec4899' : catColor.includes('red') ? '#ef4444' : catColor.includes('orange') ? '#f97316' : '#6b7280' }} />
                      <Badge variant="outline" className="text-xs">{catLabel}</Badge>
                      <span className="truncate text-xs text-muted-foreground">{e.label || e.description || ''}</span>
                    </div>
                  )
                })}
                {entries.length > 200 && (
                  <p className="text-xs text-muted-foreground text-center py-2">
                    Showing 200 of {entries.length} entries
                  </p>
                )}
              </div>
            </ScrollArea>
          </div>
        )}
      </TabsContent>

      <TabsContent value="stats" className="mt-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <BarChart3 className="h-4 w-4" /> Summary
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.total}</div>
              <p className="text-xs text-muted-foreground">Total filter entries</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <Tag className="h-4 w-4" /> Duration
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{formatTime(maxTime)}</div>
              <p className="text-xs text-muted-foreground">Total covered duration</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <Shield className="h-4 w-4" /> By Category
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-1">
                {Object.entries(stats.categories).map(([cat, count]) => (
                  <div key={cat} className="flex justify-between text-sm">
                    <span>{cat}</span>
                    <Badge variant="secondary">{count}</Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <Info className="h-4 w-4" /> By Action
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-1">
                {Object.entries(stats.actions).map(([act, count]) => (
                  <div key={act} className="flex justify-between text-sm">
                    <span className="capitalize">{act}</span>
                    <Badge variant="secondary">{count}</Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      </TabsContent>

      <TabsContent value="json" className="mt-4">
        <pre className="bg-muted rounded-lg p-4 text-sm font-mono overflow-auto max-h-[55vh] text-wrap">
          {filter.filtersJson}
        </pre>
      </TabsContent>
    </Tabs>
  )
}
