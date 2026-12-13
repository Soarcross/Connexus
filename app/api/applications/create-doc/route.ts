import { createSupabaseServerClient } from "@/lib/supabase/server"
import { createSupabaseAdminClient } from "@/lib/supabase/admin"
import { createApplicationDoc, deleteDoc, isDriveConfigured, shareDoc } from "@/lib/google-drive"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"

// Creates the Google Doc for a member's application (doc_source = 'created')
// and shares it with their contact email. Ownership is proven by reading the
// row through the member's own client: RLS only returns rows they can see,
// and the explicit member_id check keeps editors/admins (who can also read
// it) from triggering a doc for someone else.
//
// Identity is the only boundary here, so this keeps getUser().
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
    const { requestId } = parsed.data

    const { data: row } = await supabase
        .from("application_requests")
        .select(
            "id, member_id, title, contact_email, doc_source, doc_url, google_file_id, status, intake, app_type, deadline, application_url, notes"
        )
        .eq("id", requestId)
        .maybeSingle()
    if (!row || row.member_id !== user.id) {
        return NextResponse.json({ error: "Application not found." }, { status: 404 })
    }
    if (row.doc_source !== "created") {
        return NextResponse.json({ error: "This application uses your own document." }, { status: 400 })
    }
    if (row.status === "Cancelled") {
        return NextResponse.json({ error: "This application was cancelled." }, { status: 409 })
    }

    if (!isDriveConfigured()) {
        return NextResponse.json({ error: "drive_not_configured" }, { status: 503 })
    }

    if (row.google_file_id) {
        // Already created (retry after a failed share, double click): re-attempt
        // the share. Granting the same email/role again is harmless.
        try {
            await shareDoc(row.google_file_id, row.contact_email, "writer")
            return NextResponse.json({ docUrl: row.doc_url })
        } catch (err) {
            console.error("create-doc: reshare failed", err instanceof Error ? err.message : "unknown")
            return NextResponse.json({
                docUrl: row.doc_url,
                shareError: "The document exists but could not be shared with your contact email.",
            })
        }
    }

    const admin = createSupabaseAdminClient()

    // Each call creates a real Drive file, so cap it per user. Fails open like
    // /api/apply: a limiter outage should not block a legitimate member.
    const { data: withinLimit, error: rateLimitError } = await admin.rpc("check_rate_limit", {
        p_key: `create-doc:${user.id}`,
        p_max_hits: 10,
        p_window_seconds: 3600,
    })
    if (rateLimitError) {
        console.error("create-doc: rate limit check failed, allowing request", rateLimitError)
    } else if (withinLimit === false) {
        return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 })
    }

    let doc: { fileId: string; url: string }
    try {
        doc = await createApplicationDoc({
            title: row.title,
            intake: row.intake,
            appType: row.app_type,
            deadline: row.deadline,
            applicationUrl: row.application_url,
            notes: row.notes,
        })
    } catch (err) {
        console.error("create-doc: Drive create failed", err instanceof Error ? err.message : "unknown")
        return NextResponse.json({ error: "Could not create the document. Please try again." }, { status: 502 })
    }

    // Save before sharing so a share failure never orphans the doc.
    // `.is("google_file_id", null)` stops two racing requests from overwriting
    // each other's file id.
    const { data: saved, error: saveError } = await admin
        .from("application_requests")
        .update({ doc_url: doc.url, google_file_id: doc.fileId })
        .eq("id", requestId)
        .is("google_file_id", null)
        .select("id")
    if (!saveError && (!saved || saved.length === 0)) {
        // A concurrent request saved first. Drop our duplicate, return theirs.
        try {
            await deleteDoc(doc.fileId)
        } catch (err) {
            console.error("create-doc: duplicate cleanup failed", err instanceof Error ? err.message : "unknown")
        }
        const { data: winner } = await supabase
            .from("application_requests")
            .select("doc_url")
            .eq("id", requestId)
            .maybeSingle()
        if (winner?.doc_url) return NextResponse.json({ docUrl: winner.doc_url })
    }
    if (saveError || !saved || saved.length === 0) {
        console.error("create-doc: failed to save doc link", saveError?.code ?? "no row updated")
        try {
            await deleteDoc(doc.fileId)
        } catch (err) {
            console.error("create-doc: cleanup after failed save failed", err instanceof Error ? err.message : "unknown")
        }
        return NextResponse.json({ error: "The document was created but could not be saved. Please try again." }, { status: 500 })
    }

    let shareError: string | undefined
    try {
        await shareDoc(doc.fileId, row.contact_email, "writer")
    } catch (err) {
        console.error("create-doc: share failed", err instanceof Error ? err.message : "unknown")
        shareError = "The document was created but could not be shared with your contact email."
    }

    return NextResponse.json(shareError ? { docUrl: doc.url, shareError } : { docUrl: doc.url })
}
