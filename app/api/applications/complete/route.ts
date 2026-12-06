import { createSupabaseServerClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"

// The claiming editor marks a request done (complete_application RPC, run as
// the editor), then DMs the member through the existing conversations/messages
// tables. The DM is best effort: a failure never undoes the completion.
const bodySchema = z.object({
    requestId: z.string().uuid(),
    message: z.string().trim().max(1000).optional(),
})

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
    const { requestId, message } = parsed.data

    const { data: done, error } = await supabase.rpc("complete_application", { p_id: requestId })
    if (error || !done) {
        // The only exception complete_application raises for a real caller is
        // "only the claiming editor can complete"; anything else is unexpected.
        const m = (error?.message ?? "").toLowerCase()
        if (m.includes("not signed in")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
        if (m.includes("only the claiming editor")) {
            return NextResponse.json({ error: error?.message }, { status: 403 })
        }
        console.error("complete: rpc failed", error?.code)
        return NextResponse.json({ error: "Could not complete this application." }, { status: 500 })
    }

    const content =
        `Your application review for "${done.title}" is done.` + (message ? ` ${message}` : "")

    let dmError: string | undefined
    try {
        // Find-or-create, same lookup as profile-view.tsx's handleStartConversation.
        const memberId = done.member_id
        const { data: existingRows, error: findError } = await supabase
            .from("conversations")
            .select("id")
            .or(
                `and(participant_1.eq.${user.id},participant_2.eq.${memberId}),and(participant_1.eq.${memberId},participant_2.eq.${user.id})`
            )
            .order("created_at", { ascending: true })
            .limit(1)
        if (findError) throw findError

        let conversationId = existingRows?.[0]?.id
        if (!conversationId) {
            const { data: created, error: createError } = await supabase
                .from("conversations")
                .insert({ participant_1: user.id, participant_2: memberId })
                .select("id")
                .single()
            if (createError) throw createError
            conversationId = created.id
        }

        const { error: sendError } = await supabase
            .from("messages")
            .insert({ conversation_id: conversationId, sender_id: user.id, content })
        if (sendError) throw sendError

        // chat-window.tsx bumps last_message_at after every send; do the same
        // so the thread sorts to the top of the member's list.
        const { error: touchError } = await supabase
            .from("conversations")
            .update({ last_message_at: new Date().toISOString() })
            .eq("id", conversationId)
        if (touchError) throw touchError
    } catch (err) {
        console.error("complete: DM failed", err instanceof Error ? err.message : "unknown")
        dmError = "The application is marked done, but the message to the member could not be sent."
    }

    return NextResponse.json(dmError ? { ok: true, dmError } : { ok: true })
}
