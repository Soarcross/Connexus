"use client"

import * as React from "react"
import { ExternalLink, X } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/app/components/ui/avatar"
import { appTypeChip, appTypeLabel } from "@/lib/application-types"
import { initials, shortName, type PersonRef } from "./application-logic"

/** Current time that is stable across SSR + hydration, then follows the real clock. */
export function useNow(initialMs: number): Date {
    const [now, setNow] = React.useState(() => new Date(initialMs))
    React.useEffect(() => {
        setNow(new Date())
        const id = window.setInterval(() => setNow(new Date()), 60_000)
        return () => window.clearInterval(id)
    }, [])
    return now
}

export function TypeChip({ type }: { type: string }) {
    return <span className={appTypeChip(type)}>{appTypeLabel(type)}</span>
}

const STATUS_CLASS: Record<string, string> = {
    Open: "border border-border text-foreground",
    Claimed: "border border-accent text-accent",
    Done: "border border-foreground bg-foreground text-background",
    Cancelled: "border border-dashed border-muted-foreground text-muted-foreground",
}

export function StatusChip({ status }: { status: string }) {
    return (
        <span
            className={`inline-flex items-center font-mono lowercase text-[11px] leading-tight px-1.5 py-px rounded-none ${
                STATUS_CLASS[status] ?? STATUS_CLASS.Open
            }`}
        >
            {status}
        </span>
    )
}

export function EditorTag({ editor }: { editor: PersonRef | null }) {
    if (!editor) return <span className="text-xs text-muted-foreground">unclaimed</span>
    return (
        <span className="inline-flex items-center gap-1.5 text-xs">
            <Avatar className="size-5 rounded-none">
                {editor.avatar_url ? <AvatarImage src={editor.avatar_url} alt="" /> : null}
                <AvatarFallback className="rounded-none text-[9px]">{initials(editor.full_name)}</AvatarFallback>
            </Avatar>
            {shortName(editor.full_name)}
        </span>
    )
}

export function ExternalLinkIcon({ href, label }: { href: string | null; label: string }) {
    if (!href) return null
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            className="inline-flex text-muted-foreground hover:text-accent"
        >
            <ExternalLink className="size-3.5" aria-hidden />
        </a>
    )
}

// ---------------------------------------------------------------------------
// Notices. The app has no toast library, so these are small flat banners that
// stack bottom-right, announce politely, and dismiss themselves.
// ---------------------------------------------------------------------------

export type Notice = { id: number; text: string; href?: string; linkLabel?: string }

export function useNotices() {
    const [notices, setNotices] = React.useState<Notice[]>([])
    const nextId = React.useRef(1)
    const dismiss = React.useCallback((id: number) => {
        setNotices((n) => n.filter((x) => x.id !== id))
    }, [])
    const push = React.useCallback(
        (text: string, link?: { href: string; label: string }) => {
            const id = nextId.current++
            setNotices((n) => [...n.slice(-3), { id, text, href: link?.href, linkLabel: link?.label }])
            window.setTimeout(() => dismiss(id), 9000)
        },
        [dismiss]
    )
    return { notices, push, dismiss }
}

export function NoticeStack({ notices, onDismiss }: { notices: Notice[]; onDismiss: (id: number) => void }) {
    return (
        <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] flex flex-col items-stretch gap-2 sm:left-auto sm:right-4 sm:w-96"
        >
            {notices.map((n) => (
                <div
                    key={n.id}
                    className="pointer-events-auto flex items-start gap-3 border-2 border-border bg-background p-3 text-sm animate-in fade-in-0 slide-in-from-bottom-2 duration-200"
                >
                    <p className="flex-1">
                        {n.text}
                        {n.href && (
                            <>
                                {" "}
                                <a
                                    href={n.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-accent underline underline-offset-2"
                                >
                                    {n.linkLabel ?? "Open"}
                                </a>
                            </>
                        )}
                    </p>
                    <button
                        type="button"
                        onClick={() => onDismiss(n.id)}
                        aria-label="Dismiss"
                        className="text-muted-foreground hover:text-foreground"
                    >
                        <X className="size-4" aria-hidden />
                    </button>
                </div>
            ))}
        </div>
    )
}
