import { createSupabaseServerClient } from "@/lib/supabase/server"
import { createSupabaseAdminClient } from "@/lib/supabase/admin"
import { collectEditorDocs, releaseClaimsAfterRevoke, revokeEditorDriveAccess } from "@/lib/application-release"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"

// Chapter-admin counterpart of /api/admin/set-editor. A chapter admin may only
// appoint editors scoped to their OWN chapter, and only from among that
// chapter's existing members. Any chapterId in the body is ignored. Gating
// mirrors chapter-admin/set-role/route.ts.
const bodySchema = z.object({
    profileId: z.string().uuid(),
    appType: z.enum(["internship", "program", "leadership", "college", "other"]),
    grant: z.boolean(),
})

export async function POST(req: NextRequest) {
    const supabase = await createSupabaseServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const { data: caller } = await supabase
        .from("profiles")
        .select("chapter_role, chapter_id")
        .eq("id", user.id)
        .single()
    if (caller?.chapter_role !== "chapter_admin") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    if (!caller.chapter_id) {
        return NextResponse.json({ error: "You are not a member of a chapter." }, { status: 400 })
    }
    const chapterId = caller.chapter_id

    let json: unknown
    try {
        json = await req.json()
    } catch {
        return NextResponse.json({ error: "Invalid request body." }, { status: 400 })
    }
    const parsed = bodySchema.safeParse(json)
    if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 })
    const { profileId, appType, grant } = parsed.data

    const admin = createSupabaseAdminClient()
    let released = 0
    let driveRevoked = 0
    let driveFailed = 0
    let driveLookupFailed = false

    const { data: target } = await admin
        .from("profiles")
        .select("chapter_id")
        .eq("id", profileId)
        .maybeSingle()
    if (!target) return NextResponse.json({ error: "That user no longer exists." }, { status: 404 })
    if (target.chapter_id !== chapterId) {
        return NextResponse.json({ error: "That user is not a member of your chapter." }, { status: 403 })
    }

    if (grant) {
        // Expression unique index: upsert can't target it, so check first.
        const { data: found } = await admin
            .from("application_editors")
            .select("id")
            .eq("profile_id", profileId)
            .eq("app_type", appType)
            .eq("chapter_id", chapterId)
            .maybeSingle()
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
                console.error("chapter set-editor: failed to grant", error.code)
                return NextResponse.json({ error: "Failed to grant editor access." }, { status: 500 })
            }
        }
    } else {
        const { error } = await admin
            .from("application_editors")
            .delete()
            .eq("profile_id", profileId)
            .eq("app_type", appType)
            .eq("chapter_id", chapterId)
        if (error) {
            console.error("chapter set-editor: failed to revoke", error.code)
            return NextResponse.json({ error: "Failed to revoke editor access." }, { status: 500 })
        }
        // Collect doc ids first: the release clears editor_id.
        const { docs, error: docsError } = await collectEditorDocs(admin, { profileId, appType, chapterId })
        const result = await releaseClaimsAfterRevoke(admin, { profileId, appType, chapterId })
        if (result.error) {
            console.error("chapter set-editor: editor revoked but release failed", result.error)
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
