"use client"

import * as React from "react"
import { ExternalLink, X } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/app/components/ui/avatar"
import { appTypeChip, appTypeLabel } from "@/lib/application-types"
import { initials, safeHref, shortName, type PersonRef } from "./application-logic"

/** True when the user asked the OS for reduced motion. SSR-safe (false on the server). */
export function useReducedMotion(): boolean {
    return React.useSyncExternalStore(
        (cb) => {
            const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
            mq.addEventListener("change", cb)
            return () => mq.removeEventListener("change", cb)
        },
        () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        () => false
    )
}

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

export function EditorTag({ editor, status }: { editor: PersonRef | null; status?: string }) {
    if (!editor) {
        return (
            <span className="text-xs text-muted-foreground">
                {status === "Done" ? "Editor removed" : "unclaimed"}
            </span>
        )
    }
    return (
        <span className="inline-flex items-center gap-1.5 text-xs">
            <Avatar className="size-5 rounded-none">
                {safeHref(editor.avatar_url) ? <AvatarImage src={safeHref(editor.avatar_url) ?? undefined} alt="" /> : null}
                <AvatarFallback className="rounded-none text-[9px]">{initials(editor.full_name)}</AvatarFallback>
            </Avatar>
            {shortName(editor.full_name)}
        </span>
    )
}

export function ExternalLinkIcon({ href, label }: { href: string | null; label: string }) {
    const safe = safeHref(href)
    if (!safe) return null
    return (
        <a
            href={safe}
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
            setNotices((n) => [...n.slice(-3), { id, text, href: safeHref(link?.href) ?? undefined, linkLabel: link?.label }])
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
                    className="pointer-events-auto flex items-start gap-3 border-2 border-border bg-background p-3 text-sm motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-200"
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
