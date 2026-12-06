import { createSupabaseServerClient } from "@/lib/supabase/server"
import { isDriveConfigured, shareDoc } from "@/lib/google-drive"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"

// Retry for a failed Drive share at claim time. Only the claiming editor of a
// still-Claimed request may call it; the row is read through their own client.
const bodySchema = z.object({ requestId: z.string().uuid() })

export async function POST(req: NextRequest) {
    const supabase = await createSupabaseServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    let json: unknown
    try {
        json = await req.json()
    } catch {
        return NextResponse.json({ error: "Invalid request body." }, { status: 400 })
    }
    const parsed = bodySchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 })

    const { data: row } = await supabase
        .from("application_requests")
        .select("editor_id, status, doc_url, google_file_id")
        .eq("id", parsed.data.requestId)
        .maybeSingle()
    if (!row || row.editor_id !== user.id || row.status !== "Claimed") {
        return NextResponse.json({ error: "Only the claiming editor can do this." }, { status: 403 })
    }
    if (!row.google_file_id) {
        return NextResponse.json({ docUrl: row.doc_url })
    }
    if (!user.email) {
        return NextResponse.json({ docUrl: row.doc_url, shareError: "Your account has no email address." })
    }
    if (!isDriveConfigured()) {
        return NextResponse.json({ docUrl: row.doc_url, shareError: "Document sharing is not configured." })
    }

    try {
        await shareDoc(row.google_file_id, user.email, "writer")
        return NextResponse.json({ docUrl: row.doc_url })
    } catch (err) {
        console.error("reshare: share failed", err instanceof Error ? err.message : "unknown")
        return NextResponse.json({
            docUrl: row.doc_url,
            shareError: "The document could not be shared with you. Try again.",
        })
    }
}
