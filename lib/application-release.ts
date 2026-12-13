import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/types/supabase"
import { isDriveConfigured, revokeDocAccess } from "@/lib/google-drive"

/**
 * After an editor appointment is revoked, hand their still-Claimed requests of
 * that type back to the queue. Members can only edit while a request is Open,
 * so a claim held by someone who can no longer finish it would be stuck.
 *
 * Call with the service-role client: the guard trigger on application_requests
 * lets service_role (auth.uid() is null) change status/editor_id/claimed_at.
 * A scoped (chapter) revoke only releases that chapter's requests; a national
 * revoke releases the type everywhere. Returns how many requests were released, and an error string if the release failed.
 */
export async function releaseClaimsAfterRevoke(
    admin: SupabaseClient<Database>,
    opts: { profileId: string; appType: string; chapterId: string | null }
): Promise<{ released: number; error: string | null }> {
    let q = admin
        .from("application_requests")
        .update({ status: "Open", editor_id: null, claimed_at: null })
        .eq("editor_id", opts.profileId)
        .eq("status", "Claimed")
        .eq("app_type", opts.appType)
    if (opts.chapterId) q = q.eq("chapter_id", opts.chapterId)
    const { data, error } = await q.select("id")
    if (error) {
        console.error("release claims: failed", error.code)
        return { released: 0, error: error.message }
    }
    return { released: data?.length ?? 0, error: null }
}

/** Docs this editor was shared on, read BEFORE the release clears editor_id. */
export type EditorDocTarget = { fileId: string; contactEmail: string | null }

export async function collectEditorDocs(
    admin: SupabaseClient<Database>,
    opts: { profileId: string; appType: string; chapterId: string | null }
): Promise<{ docs: EditorDocTarget[]; error: boolean }> {
    let q = admin
        .from("application_requests")
        .select("google_file_id, contact_email")
        .eq("editor_id", opts.profileId)
        .eq("app_type", opts.appType)
        .in("status", ["Claimed", "Done"])
        .eq("doc_source", "created")
        .not("google_file_id", "is", null)
    if (opts.chapterId) q = q.eq("chapter_id", opts.chapterId)
    const { data, error } = await q
    if (error) {
        console.error("revoke drive: could not collect docs", error.code)
        return { docs: [], error: true }
    }
    const docs = (data ?? [])
        .filter((r) => typeof r.google_file_id === "string" && r.google_file_id)
        .map((r) => ({ fileId: r.google_file_id as string, contactEmail: r.contact_email ?? null }))
    return { docs, error: false }
}

/**
 * Best-effort: strip the revoked editor's Drive access from the docs they
 * claimed. Never throws; a Drive failure only raises driveFailed. The editor's
 * email is looked up the same way claim/route.ts shares (their auth email).
 * The member's own address is never removed.
 */
export async function revokeEditorDriveAccess(
    admin: SupabaseClient<Database>,
    opts: { profileId: string; docs: EditorDocTarget[]; lookupFailed?: boolean }
): Promise<{ driveRevoked: number; driveFailed: number; driveLookupFailed: boolean }> {
    const none = { driveRevoked: 0, driveFailed: 0, driveLookupFailed: false }
    if (opts.lookupFailed) return { ...none, driveLookupFailed: true }
    if (opts.docs.length === 0 || !isDriveConfigured()) return none

    let email: string | null | undefined
    try {
        const { data } = await admin.auth.admin.getUserById(opts.profileId)
        email = data?.user?.email
    } catch {
        email = null
    }
    if (!email) return { ...none, driveLookupFailed: true }
    const editorEmail = email.trim().toLowerCase()

    const targets = opts.docs.filter((d) => (d.contactEmail ?? "").trim().toLowerCase() !== editorEmail)
    const results = await Promise.allSettled(targets.map((d) => revokeDocAccess(d.fileId, email as string)))

    let driveRevoked = 0
    let driveFailed = 0
    results.forEach((r, i) => {
        if (r.status === "rejected") {
            driveFailed++
            console.error("revoke drive: failed for file", targets[i].fileId)
        } else if (r.value === "removed") {
            driveRevoked++
        }
    })
    return { driveRevoked, driveFailed, driveLookupFailed: false }
}
