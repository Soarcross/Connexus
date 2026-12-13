"use client"

import * as React from "react"
import { ArrowDown, ArrowUp, FileText } from "lucide-react"
import { Button } from "@/app/components/ui/button"
import { Textarea } from "@/app/components/ui/textarea"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/app/components/ui/dialog"
import { APP_TYPES } from "@/lib/application-types"
import {
    compareDeadline,
    countdownText,
    daysUntil,
    isUrgent,
    safeHref,
    shortDate,
    shortName,
    type AppRow,
} from "./application-logic"
import { ExternalLinkIcon, StatusChip, TypeChip } from "./parts"
import { parseIntake, summarizeIntake } from "./intake"

type Props = {
    mode: "queue" | "claimed"
    userId: string
    driveEnabled: boolean
    rows: AppRow[]
    now: Date
    onClaim: (row: AppRow) => Promise<void>
    onRelease: (row: AppRow) => Promise<void>
    onReshare: (row: AppRow) => Promise<void>
    onComplete: (row: AppRow, message: string) => Promise<void>
}

/** Layout C: sortable table, collapsing to stacked rows on small screens. */
export function EditorTable({ mode, userId, driveEnabled, rows, now, onClaim, onRelease, onReshare, onComplete }: Props) {
    const [dir, setDir] = React.useState<"asc" | "desc">("asc")
    const [typeFilter, setTypeFilter] = React.useState<string>("all")
    const [completing, setCompleting] = React.useState<AppRow | null>(null)

    const shown = rows
        .filter((r) => typeFilter === "all" || r.app_type === typeFilter)
        .sort((a, b) => compareDeadline(a, b, dir))

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by type">
                <span className="mr-1 text-[11px] text-muted-foreground">type</span>
                {[{ value: "all", label: "All" }, ...APP_TYPES].map((t) => (
                    <button
                        key={t.value}
                        type="button"
                        aria-pressed={typeFilter === t.value}
                        onClick={() => setTypeFilter(t.value)}
                        className={`border border-border px-2 py-0.5 text-xs ${
                            typeFilter === t.value ? "bg-foreground text-background" : "hover:bg-muted"
                        }`}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            {shown.length === 0 ? (
                <p className="border border-dashed border-border p-6 text-sm text-muted-foreground">
                    {mode === "queue"
                        ? rows.length === 0
                            ? "No open applications right now. New ones show up here as members submit them."
                            : "No open applications of that type."
                        : "You have not claimed anything yet. Pick one from the queue."}
                </p>
            ) : (
                <div className="overflow-x-auto">
                <table className="w-full border-collapse border border-border text-sm">
                    <thead>
                        <tr className="bg-muted text-left text-[11px] uppercase tracking-wider">
                            <th
                                scope="col"
                                aria-sort={dir === "asc" ? "ascending" : "descending"}
                                className="whitespace-nowrap border-b-2 border-border px-2.5 py-2"
                            >
                                <button
                                    type="button"
                                    onClick={() => setDir((d) => (d === "asc" ? "desc" : "asc"))}
                                    className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-accent"
                                >
                                    Deadline
                                    {dir === "asc" ? (
                                        <ArrowUp className="size-3 text-accent" aria-hidden />
                                    ) : (
                                        <ArrowDown className="size-3 text-accent" aria-hidden />
                                    )}
                                    <span className="sr-only">
                                        , sorted {dir === "asc" ? "soonest first" : "latest first"}. Click to reverse.
                                    </span>
                                </button>
                            </th>
                            <th scope="col" className="hidden border-b-2 border-border px-2.5 py-2 md:table-cell">
                                Type
                            </th>
                            <th scope="col" className="border-b-2 border-border px-2.5 py-2">
                                Application
                            </th>
                            <th scope="col" className="hidden border-b-2 border-border px-2.5 py-2 md:table-cell">
                                Member
                            </th>
                            <th scope="col" className="hidden border-b-2 border-border px-2.5 py-2 sm:table-cell">
                                Status
                            </th>
                            <th scope="col" className="border-b-2 border-border px-2.5 py-2">
                                <span className="sr-only">Actions</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((r) => (
                            <EditorRow
                                key={r.id}
                                row={r}
                                mode={mode}
                                userId={userId}
                                driveEnabled={driveEnabled}
                                now={now}
                                onClaim={onClaim}
                                onRelease={onRelease}
                                onReshare={onReshare}
                                onDone={() => setCompleting(r)}
                            />
                        ))}
                    </tbody>
                </table>
                </div>
            )}

            <CompleteDialog
                row={completing}
                onClose={() => setCompleting(null)}
                onConfirm={async (msg) => {
                    if (!completing) return
                    await onComplete(completing, msg)
                    setCompleting(null)
                }}
            />
        </div>
    )
}

function EditorRow({
    row,
    mode,
    userId,
    driveEnabled,
    now,
    onClaim,
    onRelease,
    onReshare,
    onDone,
}: {
    row: AppRow
    mode: "queue" | "claimed"
    userId: string
    driveEnabled: boolean
    now: Date
    onClaim: (row: AppRow) => Promise<void>
    onRelease: (row: AppRow) => Promise<void>
    onReshare: (row: AppRow) => Promise<void>
    onDone: () => void
}) {
    const [busy, setBusy] = React.useState(false)
    const urgent = isUrgent(row.deadline, row.status, now)
    const run = async (fn: () => Promise<void>) => {
        setBusy(true)
        try {
            await fn()
        } finally {
            setBusy(false)
        }
    }
    const docHref = safeHref(row.doc_url)
    const memberName = shortName(row.member?.full_name ?? null).replace("An editor", "A member")
    const intakeLine = summarizeIntake(parseIntake(row.intake) ?? { v: 1, pieces: [], counts: {}, wordLimit: null, stage: null, focus: [], prompts: [] }).join(" · ")
    const notes = row.notes?.trim() ?? ""
    const notesShort = notes.length > 160 ? `${notes.slice(0, 160).trimEnd()}…` : notes

    return (
        <tr className="border-b border-muted align-middle">
            <td className={`px-2.5 py-2.5 align-top ${urgent ? "text-destructive" : ""}`}>
                <b className="block whitespace-nowrap font-semibold">{shortDate(row.deadline)}</b>
                <span className={`text-[11px] ${urgent ? "" : "text-muted-foreground"}`}>
                    {countdownText(daysUntil(row.deadline, now))}
                </span>
            </td>
            <td className="hidden px-2.5 py-2.5 md:table-cell">
                <TypeChip type={row.app_type} />
            </td>
            <td className="px-2.5 py-2.5">
                <span className="flex items-center gap-1.5 font-semibold">
                    <span className="break-words">{row.title}</span>
                    {row.member_id === userId && (
                        <span className="border border-accent px-1 font-mono text-[10px] lowercase text-accent">Yours</span>
                    )}
                    <ExternalLinkIcon href={row.application_url} label={`Open the ${row.title} application page`} />
                </span>
                {intakeLine && <p className="mt-1 break-words text-xs text-muted-foreground">{intakeLine}</p>}
                {notesShort && (
                    <p className="mt-0.5 break-words text-xs text-muted-foreground" title={notes}>
                        Notes: {notesShort}
                    </p>
                )}
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground md:hidden">
                    <TypeChip type={row.app_type} /> <span className="sm:hidden"><StatusChip status={row.status} /></span> {memberName}
                </span>
            </td>
            <td className="hidden px-2.5 py-2.5 md:table-cell">{memberName}</td>
            <td className="hidden px-2.5 py-2.5 sm:table-cell">
                <StatusChip status={row.status} />
            </td>
            <td className="px-2.5 py-2.5">
                <div className="flex flex-wrap justify-end gap-1.5">
                    {mode === "queue" && row.member_id === userId ? (
                        <span className="text-xs text-muted-foreground">Your request</span>
                    ) : mode === "queue" ? (
                        <Button size="sm" disabled={busy} onClick={() => run(() => onClaim(row))}>
                            {busy ? "Claiming…" : "Edit this"}
                        </Button>
                    ) : (
                        <>
                            {!docHref && <span className="text-xs text-muted-foreground">No doc yet. Message the member.</span>}
                            {docHref && (
                                <Button variant="outline" size="sm" asChild>
                                    <a href={docHref} target="_blank" rel="noopener noreferrer">
                                        <FileText aria-hidden /> Open doc
                                    </a>
                                </Button>
                            )}
                            {row.doc_source === "created" && driveEnabled && docHref && (
                                <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => onReshare(row))}>
                                    Re-share to me
                                </Button>
                            )}
                            <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => onRelease(row))}>
                                Release
                            </Button>
                            <Button size="sm" disabled={busy} onClick={onDone}>
                                Mark done
                            </Button>
                        </>
                    )}
                </div>
            </td>
        </tr>
    )
}

function CompleteDialog({
    row,
    onClose,
    onConfirm,
}: {
    row: AppRow | null
    onClose: () => void
    onConfirm: (message: string) => Promise<void>
}) {
    const [message, setMessage] = React.useState("")
    const [busy, setBusy] = React.useState(false)
    React.useEffect(() => {
        if (row) setMessage("")
    }, [row])

    return (
        <Dialog open={row !== null} onOpenChange={(o) => !o && !busy && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Mark as done</DialogTitle>
                    <DialogDescription>
                        {row ? `${row.title}: the member gets a message in Connexus that the review is finished.` : ""}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-2">
                    <label htmlFor="complete-note" className="text-sm font-medium">
                        Note for the member <span className="font-normal text-muted-foreground">(optional)</span>
                    </label>
                    <Textarea
                        id="complete-note"
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        maxLength={1000}
                        rows={4}
                        placeholder="What you changed, what to look at next."
                    />
                </div>
                <div className="flex justify-end gap-2">
                    <Button variant="ghost" disabled={busy} onClick={onClose}>
                        Not yet
                    </Button>
                    <Button
                        disabled={busy}
                        onClick={async () => {
                            setBusy(true)
                            try {
                                await onConfirm(message.trim())
                            } finally {
                                setBusy(false)
                            }
                        }}
                    >
                        {busy ? "Finishing…" : "Mark done"}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
