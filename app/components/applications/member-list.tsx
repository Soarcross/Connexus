"use client"

import * as React from "react"
import { FileText } from "lucide-react"
import { Button } from "@/app/components/ui/button"
import {
    countdownText,
    daysUntil,
    groupByDeadline,
    isUrgent,
    shortDate,
    type AppRow,
} from "./application-logic"
import { EditorTag, ExternalLinkIcon, StatusChip, TypeChip } from "./parts"

type Props = {
    rows: AppRow[]
    now: Date
    onCancel: (row: AppRow) => Promise<void>
    onNew: () => void
}

/** Layout A: deadline timeline (This week / This month / Later / No deadline). */
export function MemberList({ rows, now, onCancel, onNew }: Props) {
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
                            <MemberRow key={r.id} row={r} now={now} onCancel={onCancel} />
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
}: {
    row: AppRow
    now: Date
    onCancel: (row: AppRow) => Promise<void>
}) {
    const [confirming, setConfirming] = React.useState(false)
    const [busy, setBusy] = React.useState(false)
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
                {showEditor ? <EditorTag editor={row.editor} /> : (
                    <span className="text-xs text-muted-foreground">unclaimed</span>
                )}
            </div>

            <div className="col-start-2 flex flex-wrap items-center gap-2 md:col-start-auto md:justify-end">
                {row.doc_url && (
                    <Button variant="outline" size="sm" asChild>
                        <a href={row.doc_url} target="_blank" rel="noopener noreferrer">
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
