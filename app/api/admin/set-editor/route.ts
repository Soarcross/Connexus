import { createSupabaseServerClient } from "@/lib/supabase/server"
import { createSupabaseAdminClient } from "@/lib/supabase/admin"
import { collectEditorDocs, releaseClaimsAfterRevoke, revokeEditorDriveAccess } from "@/lib/application-release"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"

// Grants or revokes an application-editor appointment (application_editors).
// Platform admins only; chapter admins use /api/chapter-admin/set-editor.
// application_editors is read-only for clients (009_applications.sql), so the
// write goes through the service-role client after the is_admin gate, same as
// set-admin/route.ts.
const bodySchema = z.object({
    profileId: z.string().uuid(),
    appType: z.enum(["internship", "program", "leadership", "college", "other"]),
    grant: z.boolean(),
    // null / omitted = national editor (every chapter).
    chapterId: z.string().uuid().nullable().optional(),
})

export async function POST(req: NextRequest) {
    const supabase = await createSupabaseServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const { data: profile } = await supabase.from("profiles").select("is_admin").eq("id", user.id).single()
    if (!profile?.is_admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

    let json: unknown
    try {
        json = await req.json()
    } catch {
        return NextResponse.json({ error: "Invalid request body." }, { status: 400 })
    }
    const parsed = bodySchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 })
    const { profileId, appType, grant } = parsed.data
    const chapterId = parsed.data.chapterId ?? null

    const admin = createSupabaseAdminClient()
    let released = 0
    let driveRevoked = 0
    let driveFailed = 0
    let driveLookupFailed = false

    const { data: target } = await admin.from("profiles").select("id").eq("id", profileId).maybeSingle()
    if (!target) return NextResponse.json({ error: "That user no longer exists." }, { status: 404 })

    if (grant) {
        // The unique index is an expression index (coalesce on chapter_id), so
        // upsert cannot target it. Check first; a racing duplicate hits 23505,
        // which is the same end state.
        let existing = admin
            .from("application_editors")
            .select("id")
            .eq("profile_id", profileId)
            .eq("app_type", appType)
        existing = chapterId ? existing.eq("chapter_id", chapterId) : existing.is("chapter_id", null)
        const { data: found } = await existing.maybeSingle()
        if (!found) {
            const { error } = await admin.from("application_editors").insert({
                profile_id: profileId,
                app_type: appType,
                chapter_id: chapterId,
                granted_by: user.id,
            })
            if (error && error.code !== "23505") {
                if (error.code === "23503") {
                    return NextResponse.json({ error: "Unknown member or chapter." }, { status: 400 })
                }
                console.error("set-editor: failed to grant", error.code)
                return NextResponse.json({ error: "Failed to grant editor access." }, { status: 500 })
            }
        }
    } else {
        let del = admin
            .from("application_editors")
            .delete()
            .eq("profile_id", profileId)
            .eq("app_type", appType)
        del = chapterId ? del.eq("chapter_id", chapterId) : del.is("chapter_id", null)
        const { error } = await del
        if (error) {
            console.error("set-editor: failed to revoke", error.code)
            return NextResponse.json({ error: "Failed to revoke editor access." }, { status: 500 })
        }
        // Collect doc ids first: the release clears editor_id.
        const { docs, error: docsError } = await collectEditorDocs(admin, { profileId, appType, chapterId })
        const result = await releaseClaimsAfterRevoke(admin, { profileId, appType, chapterId })
        if (result.error) {
            console.error("set-editor: editor revoked but release failed", result.error)
            return NextResponse.json(
                { error: "Editor removed, but their claimed applications could not be released and their doc access was not removed. Revoking again retries both." },
                { status: 500 }
            )
        }
        released = result.released
        ;({ driveRevoked, driveFailed, driveLookupFailed } = await revokeEditorDriveAccess(admin, {
            profileId,
            docs,
            lookupFailed: docsError,
        }))
    }

    return NextResponse.json({ success: true, released, driveRevoked, driveFailed, driveLookupFailed })
}
