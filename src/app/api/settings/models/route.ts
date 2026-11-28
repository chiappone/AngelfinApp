import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { db } from "@/lib/db"

interface DiscoveredModel {
  id: string
  owned_by?: string
  vision?: boolean // supports image input, if the endpoint reports it
}

// Probe an OpenAI-compatible endpoint for its available models.
// POST body: { baseUrl?: string, apiKey?: string } — falls back to the user's
// saved settings when omitted.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))

  const settings = await db.settings.findUnique({ where: { userId: session.user.id } })
  const baseUrl = (body.baseUrl || settings?.openaiBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1")
    .replace(/\/+$/, "")
  const apiKey = body.apiKey ?? settings?.openaiApiKey ?? process.env.OPENAI_API_KEY ?? ""

  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: {
        Accept: "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => "")
      return NextResponse.json(
        { error: `Endpoint returned ${res.status}`, detail: text.slice(0, 300) },
        { status: 502 },
      )
    }

    const data = await res.json()
    const raw: any[] = Array.isArray(data?.data) ? data.data : []
    const models: DiscoveredModel[] = raw
      .map((m) => ({
        id: String(m?.id ?? m?.name ?? ""),
        owned_by: m?.owned_by ? String(m.owned_by) : undefined,
        vision: m?.capabilities?.vision === true,
      }))
      .filter((m) => m.id)

    models.sort((a, b) => a.id.localeCompare(b.id))

    return NextResponse.json({ models, baseUrl })
  } catch (err: any) {
    return NextResponse.json(
      { error: `Could not reach ${baseUrl}: ${err?.message || "network error"}` },
      { status: 502 },
    )
  }
}

// Resolve the effective model for generation: if auto-detect is on, pick the
// first text-capable model from the endpoint (prefer non-vision-only names).
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const settings = await db.settings.findUnique({ where: { userId: session.user.id } })
  if (!settings?.openaiModelAuto) {
    return NextResponse.json({ auto: false, model: settings?.openaiModel || null })
  }

  const baseUrl = (settings.openaiBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "")
  const apiKey = settings.openaiApiKey ?? process.env.OPENAI_API_KEY ?? ""

  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: {
        Accept: "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      return NextResponse.json({ auto: true, model: null, error: `Endpoint returned ${res.status}` })
    }
    const data = await res.json()
    const ids: string[] = (Array.isArray(data?.data) ? data.data : [])
      .map((m: any) => String(m?.id ?? ""))
      .filter(Boolean)
      .sort()

    // Heuristic: skip embedding/audio/vision-classifier models.
    const skip = /embed|whisper|tts|audio|dall-e|clip|moderation|rerank/i
    const model = ids.find((id) => !skip.test(id)) || ids[0] || null
    return NextResponse.json({ auto: true, model, available: ids })
  } catch (err: any) {
    return NextResponse.json({ auto: true, model: null, error: err?.message || "network error" })
  }
}
