"use client"

import * as React from "react"
import { ChevronDown, Plus } from "lucide-react"
import { useRouter, useSearchParams } from "next/navigation"
import { Button } from "@/app/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/app/components/ui/dropdown-menu"
import { getSupaBrowserClient } from "@/lib/supabase/client"
import { APP_SELECT, isGoogleDocUrl, normalizeUrl, shortName, type AppRow } from "./application-logic"
import { EditorTable } from "./editor-table"
import { MemberList } from "./member-list"
import { NewApplicationDialog } from "./new-application-dialog"
import { NoticeStack, useNotices, useNow } from "./parts"
import { LeaderboardTab, StatsTab } from "./stats-panels"

type Props = {
    userId: string
    email: string
    initialMine: AppRow[]
    isEditor: boolean
    initialQueue: AppRow[]
    nowMs: number
    driveEnabled: boolean
}

type ClaimResponse = {
    ok?: boolean
    docUrl?: string | null
    shareError?: string
    dmError?: string
    docMissing?: boolean
    error?: string
}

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

// The only 403 texts claim_application raises deliberately; anything else is not shown raw.
const CLAIM_403_MESSAGES = new Set([
    "You are not an editor for this application",
    "You cannot claim your own application",
])

function upsert(rows: AppRow[], row: AppRow): AppRow[] {
    return rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [row, ...rows]
}

const EDITOR_VIEWS = ["queue", "claimed", "stats", "leaderboard"] as const
export type View = "mine" | (typeof EDITOR_VIEWS)[number]
const VIEW_LABELS: Record<View, string> = {
    mine: "My applications",
    queue: "Queue",
    claimed: "My claimed",
    stats: "Stats",
    leaderboard: "Leaderboard",
}

function resolveView(raw: string | undefined, isEditor: boolean): View {
    if (raw === "mine") return "mine"
    return isEditor && (EDITOR_VIEWS as readonly string[]).includes(raw ?? "") ? (raw as View) : "mine"
}

export function ApplicationsClient({ userId, email, initialMine, isEditor, initialQueue, nowMs, driveEnabled }: Props) {
    const router = useRouter()
    const searchParams = useSearchParams()
    const rawView = searchParams.get("view") ?? undefined
    const urlView = resolveView(rawView, isEditor)
    // The URL is the source of truth (back/forward and links work); `view` adds
    // an optimistic value so a click responds before the navigation settles.
    const [view, setView] = React.useState<View>(urlView)
    const [seenUrlView, setSeenUrlView] = React.useState<View>(urlView)
    if (seenUrlView !== urlView) {
        setSeenUrlView(urlView)
        setView(urlView)
    }
    const selectView = (v: View) => {
        setView(v)
        router.replace(`?view=${v}`, { scroll: false })
    }
    // Someone without access landed on an editor view (or a junk value): fix the URL.
    React.useEffect(() => {
        if (rawView !== undefined && rawView !== urlView) router.replace("?view=mine", { scroll: false })
    }, [rawView, urlView, router])
    const now = useNow(nowMs)
    const { notices, push, dismiss } = useNotices()
    const [mine, setMine] = React.useState<AppRow[]>(initialMine)
    const [queue, setQueue] = React.useState<AppRow[]>(initialQueue)
    const [dialogOpen, setDialogOpen] = React.useState(false)
    const [statsKey, setStatsKey] = React.useState(0)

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
            .on("postgres_changes", { event: "UPDATE", schema: "public", table: "application_requests" }, (payload) => {
                debounced()
                // A review just finished: refresh the Stats / Leaderboard tabs if open.
                if ((payload.new as { status?: string }).status === "Done") setStatsKey((k) => k + 1)
            })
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
                push(`${row.title} is no longer open.`)
                return
            }
            if (status < 200 || status >= 300 || json.error) {
                push(
                    status === 403
                        ? CLAIM_403_MESSAGES.has(json.error ?? "")
                            ? (json.error as string)
                            : "You're not an editor for this type of application."
                        : `Could not claim ${row.title}. Try again.`
                )
                return
            }
            const docUrl = json.docUrl ?? row.doc_url
            setQueue((rows) =>
                rows.map((r) =>
                    r.id === row.id ? { ...r, status: "Claimed", editor_id: userId, doc_url: docUrl } : r
                )
            )
            const shareNote = json.shareError
                ? ` ${json.shareError}`
                : ""
            push(
                json.docMissing
                    ? `You claimed ${row.title}. This request has no doc yet. Message the member.`
                    : `You claimed ${row.title}.${shareNote}`,
                docUrl ? { href: docUrl, label: "Open doc" } : undefined
            )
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
            push(json.dmError ? `Marked ${row.title} done, but the message to the member could not be sent.` : `Marked ${row.title} done. The member has been messaged.`)
        } catch {
            push(`Could not mark ${row.title} done. Check your connection.`)
        }
    }

    // Re-share the Drive doc to the claiming editor (claim-time share failed).
    const reshare = async (row: AppRow) => {
        try {
            const { status, json } = await postJSON("/api/applications/reshare", { requestId: row.id })
            if (status < 200 || status >= 300 || json.error) {
                push(
                    json.error === "no_doc"
                        ? `${row.title} has no doc to share. Message the member.`
                        : json.error === "drive_not_configured"
                          ? "Document sharing is not configured."
                          : `Could not re-share ${row.title}. Try again.`
                )
                return
            }
            if (json.shareError) {
                push(json.shareError, json.docUrl ? { href: json.docUrl, label: "Open doc" } : undefined)
            } else {
                push(`Shared ${row.title} to your account.`, json.docUrl ? { href: json.docUrl, label: "Open doc" } : undefined)
            }
        } catch {
            push(`Could not re-share ${row.title}. Check your connection.`)
        }
    }

    // ---- Member: doc recovery ----------------------------------------------
    /** Returns an error message, or null on success. */
    const addDoc = async (row: AppRow, url: string): Promise<string | null> => {
        const doc = normalizeUrl(url)
        if (!isGoogleDocUrl(doc)) return "Paste a Google Docs link (docs.google.com)."
        const { data, error } = await getSupaBrowserClient()
            .from("application_requests")
            .update({ doc_source: "own", doc_url: doc })
            .eq("id", row.id)
            .select("id")
        if (error || !data || data.length === 0) {
            return "We could not save that link. It may already have been claimed. Refresh and try again."
        }
        setMine((rows) => rows.map((r) => (r.id === row.id ? { ...r, doc_source: "own", doc_url: doc } : r)))
        push(`Saved your doc for ${row.title}.`)
        return null
    }

    const retryDoc = async (row: AppRow) => {
        try {
            const { status, json } = await postJSON("/api/applications/create-doc", { requestId: row.id })
            if (status < 200 || status >= 300 || json.error || !json.docUrl) {
                push(
                    json.error === "drive_not_configured"
                        ? "Automatic doc creation is not set up yet. Use Add your doc instead."
                        : `Could not create the doc for ${row.title}. Try again or add your own.`
                )
                return
            }
            const docUrl = json.docUrl
            setMine((rows) => rows.map((r) => (r.id === row.id ? { ...r, doc_url: docUrl } : r)))
            push(
                json.shareError
                    ? `Doc created for ${row.title}, but sharing to ${row.contact_email} failed. Reply with a personal Gmail so we can share it.`
                    : `Doc created for ${row.title}.`,
                { href: docUrl, label: "Open doc" }
            )
        } catch {
            push(`Could not create the doc for ${row.title}. Check your connection.`)
        }
    }

    // Own Open requests are shown too (labelled "Yours", no claim button).
    const queueRows = queue.filter((r) => r.status === "Open")
    const othersOpen = queueRows.filter((r) => r.member_id !== userId).length
    const claimedRows = queue.filter((r) => r.status === "Claimed" && r.editor_id === userId)
    const activeMine = mine.filter((r) => r.status !== "Cancelled")

    const memberSection = (
        <MemberList rows={mine} now={now} onCancel={cancel} onAddDoc={addDoc} onRetryDoc={retryDoc} onNew={() => setDialogOpen(true)} />
    )

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                    <h1 className="text-2xl font-semibold tracking-tight">Applications</h1>
                    <p className="max-w-prose text-sm text-muted-foreground">
                        Get a volunteer editor to look over something you are applying to. Status updates here as
                        editors pick things up.
                    </p>
                </div>
                <Button onClick={() => setDialogOpen(true)} className="shrink-0 whitespace-nowrap">
                    <Plus aria-hidden /> New application
                </Button>
            </div>

            <nav aria-label="Applications sections" className="flex flex-wrap items-end gap-x-1 border-b border-border">
                <button
                    type="button"
                    aria-current={view === "mine" ? "page" : undefined}
                    onClick={() => selectView("mine")}
                    className={`-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap ${
                        view === "mine"
                            ? "border-foreground font-semibold"
                            : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                >
                    My applications ({activeMine.length})
                </button>
                {isEditor && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm whitespace-nowrap ${
                                    view !== "mine"
                                        ? "border-foreground font-semibold"
                                        : "border-transparent text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                {view !== "mine" ? `Editor · ${VIEW_LABELS[view]}` : "Editor"}
                                {othersOpen > 0 && (
                                    <span
                                        role="img"
                                        aria-label={`${othersOpen} open request${othersOpen === 1 ? "" : "s"}`}
                                        title={`${othersOpen} open request${othersOpen === 1 ? "" : "s"}`}
                                        className="size-2 bg-accent"
                                    />
                                )}
                                <ChevronDown className="size-4" aria-hidden />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-56">
                            {EDITOR_VIEWS.map((v) => (
                                <DropdownMenuItem
                                    key={v}
                                    onSelect={() => selectView(v)}
                                    aria-current={view === v ? "page" : undefined}
                                    className={view === v ? "bg-muted font-semibold" : undefined}
                                >
                                    <span className="flex-1">{VIEW_LABELS[v]}</span>
                                    {v === "claimed" && (
                                        <span className="font-mono text-[11px] text-muted-foreground">
                                            {claimedRows.length}
                                        </span>
                                    )}
                                    {v === "queue" && (
                                        <span className="font-mono text-[11px] text-muted-foreground">
                                            {othersOpen}
                                        </span>
                                    )}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </nav>

            <div className="flex flex-col gap-3" role="region" aria-label={VIEW_LABELS[view]}>
                {view === "mine" && (
                    <section className="flex flex-col gap-3" aria-labelledby="my-apps-heading">
                        <h2 id="my-apps-heading" className="text-xl font-semibold tracking-tight">
                            My applications
                        </h2>
                        {memberSection}
                    </section>
                )}
                {view === "queue" && (
                    <EditorTable
                        mode="queue"
                        driveEnabled={driveEnabled}
                        userId={userId}
                        rows={queueRows}
                        now={now}
                        onClaim={claim}
                        onRelease={release}
                        onReshare={reshare}
                        onComplete={complete}
                    />
                )}
                {view === "claimed" && (
                    <EditorTable
                        mode="claimed"
                        driveEnabled={driveEnabled}
                        userId={userId}
                        rows={claimedRows}
                        now={now}
                        onClaim={claim}
                        onRelease={release}
                        onReshare={reshare}
                        onComplete={complete}
                    />
                )}
                {view === "stats" && <StatsTab refreshKey={statsKey} />}
                {view === "leaderboard" && <LeaderboardTab userId={userId} refreshKey={statsKey} />}
            </div>

            <NewApplicationDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                defaultEmail={email}
                driveEnabled={driveEnabled}
                now={now}
                onSaved={(row) => {
                    setMine((rows) => upsert(rows, row))
                    // An editor who submits sees it in the queue at once (realtime catches up later).
                    if (isEditor && row.status === "Open") setQueue((rows) => upsert(rows, row))
                }}
            />
            <NoticeStack notices={notices} onDismiss={dismiss} />
        </div>
    )
}
