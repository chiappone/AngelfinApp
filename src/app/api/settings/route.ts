import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { db } from "@/lib/db"

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  let settings = await db.settings.findUnique({
    where: { userId: session.user.id },
  })

  if (!settings) {
    settings = await db.settings.create({
      data: { userId: session.user.id },
    })
  }

  return NextResponse.json(settings)
}

export async function PUT(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await req.json()

  // Clamp muteLeadMs to sane bounds (0-3000ms); undefined leaves it unchanged.
  let muteLeadMs: number | undefined
  if (body.muteLeadMs !== undefined) {
    const n = parseInt(body.muteLeadMs, 10)
    if (!isNaN(n)) muteLeadMs = Math.min(3000, Math.max(0, n))
  }

  const settings = await db.settings.upsert({
    where: { userId: session.user.id },
    update: {
      ...(body.jellyfinBaseUrl !== undefined && { jellyfinBaseUrl: body.jellyfinBaseUrl }),
      ...(body.jellyfinApiKey !== undefined && { jellyfinApiKey: body.jellyfinApiKey }),
      ...(body.openaiApiKey !== undefined && { openaiApiKey: body.openaiApiKey }),
      ...(body.openaiBaseUrl !== undefined && { openaiBaseUrl: body.openaiBaseUrl }),
      ...(body.openaiModel !== undefined && { openaiModel: body.openaiModel }),
      ...(body.openaiModelAuto !== undefined && { openaiModelAuto: !!body.openaiModelAuto }),
      ...(muteLeadMs !== undefined && { muteLeadMs }),
    },
    create: {
      userId: session.user.id,
      jellyfinBaseUrl: body.jellyfinBaseUrl,
      jellyfinApiKey: body.jellyfinApiKey,
      openaiApiKey: body.openaiApiKey,
      openaiBaseUrl: body.openaiBaseUrl,
      openaiModel: body.openaiModel,
      ...(body.openaiModelAuto !== undefined && { openaiModelAuto: !!body.openaiModelAuto }),
      ...(muteLeadMs !== undefined && { muteLeadMs }),
    },
  })

  return NextResponse.json(settings)
}
