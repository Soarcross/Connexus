import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/types/supabase"

/**
 * After an editor appointment is revoked, hand their still-Claimed requests of
 * that type back to the queue. Members can only edit while a request is Open,
 * so a claim held by someone who can no longer finish it would be stuck.
 *
 * Call with the service-role client: the guard trigger on application_requests
 * lets service_role (auth.uid() is null) change status/editor_id/claimed_at.
 * A scoped (chapter) revoke only releases that chapter's requests; a national
 * revoke releases the type everywhere. Returns how many requests were released.
 */
export async function releaseClaimsAfterRevoke(
    admin: SupabaseClient<Database>,
    opts: { profileId: string; appType: string; chapterId: string | null }
): Promise<number> {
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
        return 0
    }
    return data?.length ?? 0
}
