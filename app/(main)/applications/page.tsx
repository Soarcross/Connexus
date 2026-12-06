import { redirect } from "next/navigation"
import { isDriveConfigured } from "@/lib/google-drive"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import { getServerUser } from "@/lib/supabase/user"
import { ApplicationsClient } from "@/app/components/applications/applications-client"
import { APP_SELECT, currentMs } from "@/app/components/applications/application-logic"

export default async function ApplicationsPage() {
    const supabase = await createSupabaseServerClient()
    const user = await getServerUser(supabase)
    if (!user) redirect("/login")

    // One round trip's worth of latency: none of these depends on another.
    // The queue query is scoped by RLS (Open rows this user may edit, plus rows
    // they claimed); for a non-editor it only returns their own rows, which is
    // discarded below.
    const [mineRes, editorRes, queueRes, adminRes] = await Promise.all([
        supabase
            .from("application_requests")
            .select(APP_SELECT)
            .eq("member_id", user.id)
            .neq("status", "Cancelled")
            .order("deadline", { ascending: true, nullsFirst: false }),
        supabase.from("application_editors").select("id").eq("profile_id", user.id).limit(1),
        supabase
            .from("application_requests")
            .select(APP_SELECT)
            .in("status", ["Open", "Claimed"])
            .order("deadline", { ascending: true, nullsFirst: false }),
        supabase.from("profiles").select("is_admin").eq("id", user.id).maybeSingle(),
    ])

    // Platform admins get the editor area too (RLS already lets them see every request).
    const isEditor = (editorRes.data?.length ?? 0) > 0 || adminRes.data?.is_admin === true

    return (
        <ApplicationsClient
            userId={user.id}
            email={user.email ?? ""}
            initialMine={mineRes.data ?? []}
            isEditor={isEditor}
            initialQueue={isEditor ? (queueRes.data ?? []) : []}
            nowMs={currentMs()}
            driveEnabled={isDriveConfigured()}
        />
    )
}
