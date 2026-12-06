"use client"

import * as React from "react"
import { Plus } from "lucide-react"
import { Button } from "@/app/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/app/components/ui/tabs"
import { getSupaBrowserClient } from "@/lib/supabase/client"
import { APP_SELECT, shortName, type AppRow } from "./application-logic"
import { EditorTable } from "./editor-table"
import { MemberList } from "./member-list"
import { NewApplicationDialog } from "./new-application-dialog"
import { NoticeStack, useNotices, useNow } from "./parts"

type Props = {
    userId: string
    email: string
    initialMine: AppRow[]
    isEditor: boolean
    initialQueue: AppRow[]
    nowMs: number
}

type ClaimResponse = { ok?: boolean; docUrl?: string | null; shareError?: unknown; error?: string }

async function fetchRow(id: string): Promise<AppRow | null> {
    const { data } = await getSupaBrowserClient()
        .from("application_requests")
        .select(APP_SELECT)
        .eq("id", id)
        .maybeSingle()
    return data ?? null
}

async function postJSON(url: string, body: unknown): Promise<{ status: number; json: ClaimResponse }> {
    const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    })
    const json: ClaimResponse = await res.json().catch(() => ({}))
    return { status: res.status, json }
}

function upsert(rows: AppRow[], row: AppRow): AppRow[] {
    return rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [row, ...rows]
}

export function ApplicationsClient({ userId, email, initialMine, isEditor, initialQueue, nowMs }: Props) {
    const now = useNow(nowMs)
    const { notices, push, dismiss } = useNotices()
    const [mine, setMine] = React.useState<AppRow[]>(initialMine)
    const [queue, setQueue] = React.useState<AppRow[]>(initialQueue)
    const [dialogOpen, setDialogOpen] = React.useState(false)

    const mineRef = React.useRef(mine)
    React.useEffect(() => {
        mineRef.current = mine
    }, [mine])

    // ---- Member: live status updates for my own requests --------------------
    React.useEffect(() => {
        const supabase = getSupaBrowserClient()
        const channel = supabase
            .channel(`applications-mine-${userId}`)
            .on(
                "postgres_changes",
                {
                    event: "UPDATE",
                    schema: "public",
                    table: "application_requests",
                    filter: `member_id=eq.${userId}`,
                },
                async (payload) => {
                    const changed = payload.new as { id?: string }
                    if (!changed.id) return
                    const prev = mineRef.current.find((r) => r.id === changed.id)
                    // Refetch the row so the claiming editor's name comes with it.
                    const fresh = await fetchRow(changed.id)
                    if (!fresh) return
                    setMine((rows) => upsert(rows, fresh))
                    if (fresh.status === "Claimed" && prev?.status !== "Claimed") {
                        push(`${shortName(fresh.editor?.full_name)} is now editing ${fresh.title}`)
                    } else if (fresh.status === "Done" && prev?.status !== "Done") {
                        push(`Your review for ${fresh.title} is done`)
                    }
                }
            )
            .subscribe()
        return () => {
            supabase.removeChannel(channel)
        }
    }, [userId, push])

    // ---- Editor: queue refresh (realtime + focus + 60 s poll) ---------------
    const refreshQueue = React.useCallback(async () => {
        const { data, error } = await getSupaBrowserClient()
            .from("application_requests")
            .select(APP_SELECT)
            .in("status", ["Open", "Claimed"])
            .order("deadline", { ascending: true, nullsFirst: false })
        if (error || !data) return
        setQueue(data)
    }, [])

    React.useEffect(() => {
        if (!isEditor) return
        const supabase = getSupaBrowserClient()
        let timer: number | undefined
        const debounced = () => {
            window.clearTimeout(timer)
            timer = window.setTimeout(() => void refreshQueue(), 400)
        }
        const channel = supabase
            .channel(`applications-queue-${userId}`)
            .on("postgres_changes", { event: "INSERT", schema: "public", table: "application_requests" }, debounced)
            .on("postgres_changes", { event: "UPDATE", schema: "public", table: "application_requests" }, debounced)
            .subscribe()

        // Editors lose SELECT on a row the moment someone else claims it, and
        // Realtime does not deliver that loss, so poll while the tab is visible.
        const visible = () => document.visibilityState === "visible"
        const onFocus = () => {
            if (visible()) void refreshQueue()
        }
        const interval = window.setInterval(() => {
            if (visible()) void refreshQueue()
        }, 60_000)
        window.addEventListener("focus", onFocus)
        document.addEventListener("visibilitychange", onFocus)
        return () => {
            window.clearTimeout(timer)
            window.clearInterval(interval)
            window.removeEventListener("focus", onFocus)
            document.removeEventListener("visibilitychange", onFocus)
            supabase.removeChannel(channel)
        }
    }, [isEditor, userId, refreshQueue])

    // ---- Member actions ----------------------------------------------------
    const cancel = async (row: AppRow) => {
        const { error } = await getSupaBrowserClient().rpc("cancel_application", { p_id: row.id })
        if (error) {
            push(`Could not cancel ${row.title}. It may have just been finished.`)
            return
        }
        setMine((rows) => rows.map((r) => (r.id === row.id ? { ...r, status: "Cancelled" } : r)))
        setQueue((rows) => rows.filter((r) => r.id !== row.id))
        push(`Cancelled ${row.title}`)
    }

    // ---- Editor actions ----------------------------------------------------
    const claim = async (row: AppRow) => {
        try {
            const { status, json } = await postJSON("/api/applications/claim", { requestId: row.id })
            if (status === 409) {
                setQueue((rows) => rows.filter((r) => r.id !== row.id))
                push(`Someone else claimed ${row.title} first.`)
                return
            }
            if (status < 200 || status >= 300 || json.error) {
                push(`Could not claim ${row.title}. Try again.`)
                return
            }
            const docUrl = json.docUrl ?? row.doc_url
            setQueue((rows) =>
                rows.map((r) =>
                    r.id === row.id ? { ...r, status: "Claimed", editor_id: userId, doc_url: docUrl } : r
                )
            )
            const shareNote = json.shareError
                ? " We could not share the doc to your account, so request access from the doc."
                : ""
            push(
                `You claimed ${row.title}.${shareNote}`,
                docUrl ? { href: docUrl, label: "Open doc" } : undefined
            )
            if (docUrl) window.open(docUrl, "_blank", "noopener,noreferrer")
        } catch {
            push(`Could not claim ${row.title}. Check your connection.`)
        }
    }

    const release = async (row: AppRow) => {
        const { error } = await getSupaBrowserClient().rpc("release_application", { p_id: row.id })
        if (error) {
            push(`Could not release ${row.title}.`)
            return
        }
        setQueue((rows) =>
            rows.map((r) => (r.id === row.id ? { ...r, status: "Open", editor_id: null, editor: null } : r))
        )
        push(`Released ${row.title} back to the queue`)
    }

    const complete = async (row: AppRow, message: string) => {
        try {
            const { status, json } = await postJSON("/api/applications/complete", {
                requestId: row.id,
                ...(message ? { message } : {}),
            })
            if (status < 200 || status >= 300 || json.error) {
                push(`Could not mark ${row.title} done. Try again.`)
                return
            }
            setQueue((rows) => rows.filter((r) => r.id !== row.id))
            push(`Marked ${row.title} done. The member has been emailed.`)
        } catch {
            push(`Could not mark ${row.title} done. Check your connection.`)
        }
    }

    const queueRows = queue.filter((r) => r.member_id !== userId && r.status === "Open")
    const claimedRows = queue.filter((r) => r.status === "Claimed" && r.editor_id === userId)
    const activeMine = mine.filter((r) => r.status !== "Cancelled")

    const memberSection = (
        <MemberList rows={mine} now={now} onCancel={cancel} onNew={() => setDialogOpen(true)} />
    )

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex flex-col gap-1">
                    <h1 className="text-2xl font-semibold tracking-tight">Applications</h1>
                    <p className="max-w-prose text-sm text-muted-foreground">
                        Get a volunteer editor to look over something you are applying to. Status updates here as
                        editors pick things up.
                    </p>
                </div>
                <Button onClick={() => setDialogOpen(true)} className="shrink-0 self-start">
                    <Plus aria-hidden /> New application
                </Button>
            </div>

            {isEditor ? (
                <Tabs defaultValue="mine" className="gap-4">
                    <TabsList variant="line" className="w-full justify-start">
                        <TabsTrigger value="mine">My applications ({activeMine.length})</TabsTrigger>
                        <TabsTrigger value="queue">Queue ({queueRows.length})</TabsTrigger>
                        <TabsTrigger value="claimed">My claimed ({claimedRows.length})</TabsTrigger>
                    </TabsList>
                    <TabsContent value="mine">{memberSection}</TabsContent>
                    <TabsContent value="queue">
                        <EditorTable
                            mode="queue"
                            rows={queueRows}
                            now={now}
                            onClaim={claim}
                            onRelease={release}
                            onComplete={complete}
                        />
                    </TabsContent>
                    <TabsContent value="claimed">
                        <EditorTable
                            mode="claimed"
                            rows={claimedRows}
                            now={now}
                            onClaim={claim}
                            onRelease={release}
                            onComplete={complete}
                        />
                    </TabsContent>
                </Tabs>
            ) : (
                <section className="flex flex-col gap-3" aria-labelledby="my-apps-heading">
                    <h2 id="my-apps-heading" className="text-xl font-semibold tracking-tight">
                        My applications
                    </h2>
                    {memberSection}
                </section>
            )}

            <NewApplicationDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                userId={userId}
                defaultEmail={email}
                now={now}
                onSaved={(row) => setMine((rows) => upsert(rows, row))}
            />
            <NoticeStack notices={notices} onDismiss={dismiss} />
        </div>
    )
}
