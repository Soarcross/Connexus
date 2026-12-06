"use client"

import * as React from "react"
import Link from "next/link"
import { FileText } from "lucide-react"
import { Button } from "@/app/components/ui/button"
import {
    countdownText,
    daysUntil,
    groupByDeadline,
    isUrgent,
    safeHref,
    shortDate,
    type AppRow,
} from "./application-logic"
import { EditorTag, ExternalLinkIcon, StatusChip, TypeChip } from "./parts"

type Props = {
    rows: AppRow[]
    now: Date
    onCancel: (row: AppRow) => Promise<void>
    onAddDoc: (row: AppRow, url: string) => Promise<string | null>
    onRetryDoc: (row: AppRow) => Promise<void>
    onNew: () => void
}

/** Layout A: deadline timeline (This week / This month / Later / No deadline). */
export function MemberList({ rows, now, onCancel, onAddDoc, onRetryDoc, onNew }: Props) {
    const visible = rows.filter((r) => r.status !== "Cancelled")
    const groups = groupByDeadline(visible, now)

    if (visible.length === 0) {
        return (
            <div className="flex flex-col items-start gap-3 border border-dashed border-border p-6">
                <p className="text-sm text-muted-foreground">
                    Nothing here yet. Add an application and a volunteer editor will pick it up.
                </p>
                <Button onClick={onNew}>New application</Button>
            </div>
        )
    }

    return (
        <div className="flex flex-col gap-6">
            {groups.map((g) => (
                <section key={g.key} aria-label={g.label}>
                    <h3 className="flex items-baseline justify-between border-b border-border pb-1 text-base">
                        {g.label}
                        <span className="font-mono text-[11px] text-muted-foreground">{g.rows.length}</span>
                    </h3>
                    <ul>
                        {g.rows.map((r) => (
                            <MemberRow key={r.id} row={r} now={now} onCancel={onCancel} onAddDoc={onAddDoc} onRetryDoc={onRetryDoc} />
                        ))}
                    </ul>
                </section>
            ))}
        </div>
    )
}

function MemberRow({
    row,
    now,
    onCancel,
    onAddDoc,
    onRetryDoc,
}: {
    row: AppRow
    now: Date
    onCancel: (row: AppRow) => Promise<void>
    onAddDoc: (row: AppRow, url: string) => Promise<string | null>
    onRetryDoc: (row: AppRow) => Promise<void>
}) {
    const [confirming, setConfirming] = React.useState(false)
    const [busy, setBusy] = React.useState(false)
    const [adding, setAdding] = React.useState(false)
    const [docInput, setDocInput] = React.useState("")
    const [docError, setDocError] = React.useState<string | null>(null)
    const docHref = safeHref(row.doc_url)
    // Members can only edit a request while it is Open, so recovery actions stop once it is claimed.
    const missingDoc = row.doc_source === "created" && !row.doc_url && row.status === "Open"
    const claimedNoDoc = !row.doc_url && row.status === "Claimed"
    const urgent = isUrgent(row.deadline, row.status, now)
    const cancellable = row.status === "Open" || row.status === "Claimed"
    const showEditor = row.status === "Claimed" || row.status === "Done"

    return (
        <li className="grid grid-cols-[64px_1fr] items-center gap-x-3 gap-y-2 border-b border-muted py-3 md:grid-cols-[84px_1fr_auto_auto] md:gap-x-4">
            <div className={urgent ? "text-destructive" : undefined}>
                <b className="block text-sm font-semibold">{shortDate(row.deadline)}</b>
                <span className={`text-[11px] ${urgent ? "" : "text-muted-foreground"}`}>
                    {countdownText(daysUntil(row.deadline, now))}
                </span>
            </div>

            <div className="flex min-w-0 flex-col items-start gap-1 md:flex-row md:flex-wrap md:items-center md:gap-2.5">
                <TypeChip type={row.app_type} />
                <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                    <span className="truncate">{row.title}</span>
                    <ExternalLinkIcon href={row.application_url} label={`Open the ${row.title} application page`} />
                </span>
            </div>

            <div className="col-start-2 flex flex-wrap items-center gap-3 md:col-start-auto md:justify-end">
                <StatusChip status={row.status} />
                {showEditor ? <EditorTag editor={row.editor} status={row.status} /> : (
                    <span className="text-xs text-muted-foreground">unclaimed</span>
                )}
            </div>

            <div className="col-start-2 flex flex-wrap items-center gap-2 md:col-start-auto md:justify-end">
                {claimedNoDoc && (
                    <span className="text-xs text-muted-foreground">
                        No doc attached. Message your editor with the link.{" "}
                        <Link href="/messages" className="text-accent underline underline-offset-2">
                            Open messages
                        </Link>
                    </span>
                )}
                {missingDoc && !adding && (
                    <>
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={async () => {
                                setBusy(true)
                                await onRetryDoc(row)
                                setBusy(false)
                            }}
                        >
                            {busy ? "Creating…" : "Retry doc"}
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
                            Add your doc
                        </Button>
                    </>
                )}
                {missingDoc && adding && (
                    <form
                        className="flex w-full flex-col gap-1.5"
                        onSubmit={async (e) => {
                            e.preventDefault()
                            setBusy(true)
                            const err = await onAddDoc(row, docInput)
                            setBusy(false)
                            if (err) setDocError(err)
                            else setAdding(false)
                        }}
                    >
                        <label htmlFor={`doc-${row.id}`} className="text-xs text-muted-foreground">
                            Link to your Google Doc (sharing: Anyone with the link, Commenter)
                        </label>
                        <div className="flex gap-2">
                            <input
                                id={`doc-${row.id}`}
                                value={docInput}
                                onChange={(e) => {
                                    setDocInput(e.target.value)
                                    setDocError(null)
                                }}
                                inputMode="url"
                                placeholder="https://docs.google.com/document/d/…"
                                aria-invalid={docError ? true : undefined}
                                className="h-8 min-w-0 flex-1 border border-border bg-background px-2 text-xs"
                            />
                            <Button type="submit" size="sm" disabled={busy}>
                                Save
                            </Button>
                            <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(false)}>
                                Cancel
                            </Button>
                        </div>
                        {docError && (
                            <p role="alert" className="text-xs text-destructive">
                                {docError}
                            </p>
                        )}
                    </form>
                )}
                {docHref && (
                    <Button variant="outline" size="sm" asChild>
                        <a href={docHref} target="_blank" rel="noopener noreferrer">
                            <FileText aria-hidden /> Open doc
                        </a>
                    </Button>
                )}
                {cancellable &&
                    (confirming ? (
                        <>
                            <Button
                                variant="destructive"
                                size="sm"
                                disabled={busy}
                                onClick={async () => {
                                    setBusy(true)
                                    await onCancel(row)
                                    setBusy(false)
                                    setConfirming(false)
                                }}
                            >
                                {busy ? "Cancelling…" : "Yes, cancel"}
                            </Button>
                            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
                                Keep
                            </Button>
                        </>
                    ) : (
                        <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
                            Cancel
                        </Button>
                    ))}
            </div>
        </li>
    )
}
