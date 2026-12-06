import { createSupabaseServerClient } from "@/lib/supabase/server"
import { isDriveConfigured, shareDoc } from "@/lib/google-drive"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"

// An editor claims a request from the queue. The claim itself is the
// claim_application RPC, called with the editor's own client so auth.uid()
// inside it is the editor -- that is where first-claim-wins and the editor
// check live. This route only adds the Drive share on top.
const bodySchema = z.object({ requestId: z.string().uuid() })

// claim_application raises plain-text exceptions (P0001); map them to statuses.
function statusForClaimError(message: string): number {
    const m = message.toLowerCase()
    if (m.includes("already claimed")) return 409
    if (m.includes("not an editor") || m.includes("cannot claim your own")) return 403
    if (m.includes("not found")) return 404
    if (m.includes("not signed in")) return 401
    return 500
}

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

    const { data: claimed, error } = await supabase.rpc("claim_application", { p_id: parsed.data.requestId })
    if (error || !claimed) {
        const status = statusForClaimError(error?.message ?? "")
        if (status === 500) console.error("claim: rpc failed", error?.code)
        return NextResponse.json(
            { error: status === 500 ? "Could not claim this application." : error?.message },
            { status }
        )
    }

    let shareError: string | undefined
    if (claimed.doc_source === "created" && claimed.google_file_id) {
        if (!user.email) {
            shareError = "Your account has no email address, so the document could not be shared with you."
        } else if (!isDriveConfigured()) {
            shareError = "Document sharing is not configured. Ask the member to share the document with you."
        } else {
            try {
                await shareDoc(claimed.google_file_id, user.email, "writer")
            } catch (err) {
                console.error("claim: share failed", err instanceof Error ? err.message : "unknown")
                shareError = "You claimed the application, but the document could not be shared with you."
            }
        }
    }

    // Without a doc the editor has nothing to open: the client tells them to message the member.
    const docMissing = !claimed.doc_url
    return NextResponse.json({
        ok: true,
        docUrl: claimed.doc_url,
        ...(docMissing ? { docMissing: true } : {}),
        ...(shareError ? { shareError } : {}),
    })
}
