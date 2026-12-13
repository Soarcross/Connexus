// Pure helpers for the Applications tab: timeline grouping, countdown text,
// per-slide validation. No React, no Supabase client, so they can be run
// directly with `node --experimental-strip-types`.
import type { Database } from "@/types/supabase"
import { EMPTY_INTAKE_DRAFT, MAX_WORD_LIMIT, essaySlots, hasCountable, promptsFit, type IntakeDraft } from "./intake"

type RequestRow = Database["public"]["Tables"]["application_requests"]["Row"]

export type PersonRef = { id: string; full_name: string | null; avatar_url: string | null }

export type AppRow = Pick<
    RequestRow,
    | "id"
    | "member_id"
    | "app_type"
    | "title"
    | "application_url"
    | "deadline"
    | "contact_email"
    | "notes"
    | "doc_source"
    | "doc_url"
    | "status"
    | "editor_id"
    | "created_at"
    | "intake"
> & {
    editor: PersonRef | null
    member: PersonRef | null
}

/** Columns selected everywhere, with the editor and member embeds. */
export const APP_SELECT = "id, member_id, app_type, title, application_url, deadline, contact_email, notes, doc_source, doc_url, status, editor_id, created_at, intake, editor:profiles!application_requests_editor_id_fkey(id, full_name, avatar_url), member:profiles!application_requests_member_id_fkey(id, full_name, avatar_url)" as const

const MS_DAY = 86_400_000

/** "YYYY-MM-DD" for a Date in the local timezone. */
export function localISODate(d: Date): string {
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${y}-${m}-${day}`
}

function parseISODate(iso: string): { y: number; m: number; d: number } | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
    if (!match) return null
    return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) }
}

/** Whole calendar days from `now` (local) to the deadline date. Negative when past. */
export function daysUntil(deadline: string | null, now: Date): number | null {
    if (!deadline) return null
    const p = parseISODate(deadline)
    if (!p) return null
    const target = Date.UTC(p.y, p.m - 1, p.d)
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
    return Math.round((target - today) / MS_DAY)
}

export function countdownText(days: number | null): string {
    if (days === null) return "no deadline"
    if (days === 0) return "today"
    if (days === 1) return "tomorrow"
    if (days === -1) return "yesterday"
    if (days < 0) return `${-days} days ago`
    if (days <= 60) return `in ${days} days`
    return `in ${Math.round(days / 30)} months`
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** "Dec 11" from an ISO date, without timezone drift. */
export function shortDate(deadline: string | null): string {
    if (!deadline) return "No date"
    const p = parseISODate(deadline)
    if (!p) return "No date"
    return `${MONTHS[p.m - 1]} ${p.d}`
}

/** "Maya R." from "Maya Rodriguez". */
export function shortName(full: string | null | undefined): string {
    const parts = (full ?? "").trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0) return "An editor"
    if (parts.length === 1) return parts[0]
    return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`
}

export function initials(full: string | null | undefined): string {
    const parts = (full ?? "").trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0) return "?"
    return ((parts[0][0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase()
}

export type GroupKey = "week" | "month" | "later" | "none"
export const GROUP_LABELS: Record<GroupKey, string> = {
    week: "This week",
    month: "This month",
    later: "Later",
    none: "No deadline",
}

export function groupKeyFor(deadline: string | null, now: Date): GroupKey {
    const d = daysUntil(deadline, now)
    if (d === null) return "none"
    if (d <= 7) return "week" // overdue rows stay on top, in the most urgent group
    if (d <= 31) return "month"
    return "later"
}

type Sortable = { deadline: string | null; created_at: string; id: string }

/** Deadline order with nulls last in both directions; ties by created_at then id. */
export function compareDeadline(a: Sortable, b: Sortable, dir: "asc" | "desc" = "asc"): number {
    if (a.deadline === null && b.deadline === null) {
        return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
    }
    if (a.deadline === null) return 1
    if (b.deadline === null) return -1
    const c = a.deadline.localeCompare(b.deadline)
    const signed = dir === "asc" ? c : -c
    return signed || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
}

export function groupByDeadline<T extends Sortable>(
    rows: T[],
    now: Date
): { key: GroupKey; label: string; rows: T[] }[] {
    const buckets: Record<GroupKey, T[]> = { week: [], month: [], later: [], none: [] }
    for (const r of [...rows].sort((a, b) => compareDeadline(a, b))) {
        buckets[groupKeyFor(r.deadline, now)].push(r)
    }
    return (["week", "month", "later", "none"] as GroupKey[])
        .filter((k) => buckets[k].length > 0)
        .map((k) => ({ key: k, label: GROUP_LABELS[k], rows: buckets[k] }))
}

/** Within 7 days (or overdue) and still being worked on. */
export function isUrgent(deadline: string | null, status: string, now: Date): boolean {
    if (status === "Done" || status === "Cancelled") return false
    const d = daysUntil(deadline, now)
    return d !== null && d <= 7
}

// ---------------------------------------------------------------------------
// Form validation (one question per slide)
// ---------------------------------------------------------------------------

export type DocSource = "created" | "own"

export type FormState = IntakeDraft & {
    appType: string
    title: string
    url: string
    deadline: string
    noDeadline: boolean
    email: string
    docSource: DocSource | ""
    ownDocUrl: string
    notes: string
}

export const EMPTY_FORM: FormState = {
    ...EMPTY_INTAKE_DRAFT,
    appType: "",
    title: "",
    url: "",
    deadline: "",
    noDeadline: false,
    email: "",
    docSource: "",
    ownDocUrl: "",
    notes: "",
}

export type SlideId =
    | "type"
    | "pieces"
    | "stage"
    | "focus"
    | "title"
    | "due"
    | "counts"
    | "email"
    | "share"
    | "prompts"
    | "notes"

export const ALL_SLIDES: SlideId[] = [
    "type",
    "pieces",
    "stage",
    "focus",
    "title",
    "due",
    "counts",
    "email",
    "share",
    "prompts",
    "notes",
]

/** Slides the member actually sees, in order. Counts and prompts are conditional. */
export function activeSlides(f: FormState): SlideId[] {
    return ALL_SLIDES.filter((id) => {
        if (id === "counts") return hasCountable(f.pieces)
        if (id === "prompts") return f.docSource === "created" && essaySlots(f.pieces, f.counts).length > 0
        return true
    })
}

export function isHttpUrl(s: string): boolean {
    try {
        const u = new URL(s)
        return u.protocol === "http:" || u.protocol === "https:"
    } catch {
        return false
    }
}

/** Adds https:// to a bare host so "example.com/apply" is accepted. */
export function normalizeUrl(s: string): string {
    const t = s.trim()
    if (!t) return ""
    return /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`
}

export function isEmail(s: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim()) && s.trim().length <= 320
}

export function isGoogleDocUrl(s: string): boolean {
    if (!isHttpUrl(s)) return false
    const host = new URL(s).hostname.toLowerCase()
    return host === "docs.google.com" || host === "drive.google.com"
}

/** Returns an error message, or null when slide `id` is valid. */
export function validateSlide(
    id: SlideId,
    f: FormState,
    now: Date,
    allowedTypes: readonly string[]
): string | null {
    switch (id) {
        case "type":
            return allowedTypes.includes(f.appType)
                ? null
                : "Pick the kind of application."
        case "title": {
            const t = f.title.trim()
            if (t.length === 0) return "Give the application a name."
            if (t.length > 200) return "Keep the name under 200 characters."
            if (f.url.trim()) {
                const u = normalizeUrl(f.url)
                if (u.length > 2000 || !isHttpUrl(u)) return "That link does not look right. Paste the full web address."
            }
            return null
        }
        case "due": {
            if (f.noDeadline) return null
            if (!f.deadline) return "Pick a deadline, or choose no fixed deadline."
            const d = daysUntil(f.deadline, now)
            if (d === null) return "That date does not look right."
            if (d < 0) return "That date has already passed."
            return null
        }
        case "email":
            return isEmail(f.email) ? null : "Enter a valid email address."
        case "share": {
            if (f.docSource !== "created" && f.docSource !== "own") return "Choose how you want to share your work."
            if (f.docSource === "own") {
                if (!f.ownDocUrl.trim()) return "Paste the link to your doc."
                const u = normalizeUrl(f.ownDocUrl)
                if (u.length > 2000 || !isGoogleDocUrl(u)) return "Paste a Google Docs link (docs.google.com)."
            }
            return null
        }
        case "notes":
            return f.notes.length <= 4000 ? null : "Keep the notes under 4000 characters."
        case "pieces":
            return f.pieces.length > 0 ? null : "Pick at least one."
        case "counts": {
            if (f.wordLimit.trim()) {
                const n = Number(f.wordLimit)
                if (!Number.isInteger(n) || n < 1 || n > MAX_WORD_LIMIT) {
                    return `Enter a word limit between 1 and ${MAX_WORD_LIMIT}, or leave it blank.`
                }
            }
            return null
        }
        case "prompts":
            return promptsFit(f)
                ? null
                : "Those prompts are too long to save together. Shorten them, or paste the rest into your doc."
        default:
            return null
    }
}

/** Wall clock in ms; wrapped so server components can call it without tripping react-hooks/purity. */
export function currentMs(): number {
    return Date.now()
}

/**
 * The URL itself when it is a plain http(s) URL, else null. Every href and
 * window.open for a stored application_url / doc_url goes through this, so a
 * javascript: or data: value that somehow got into the database is shown as
 * plain text, never made clickable.
 */
export function safeHref(s: string | null | undefined): string | null {
    if (!s) return null
    return isHttpUrl(s) ? s : null
}

/** Today's date (YYYY-MM-DD) in the members' timezone, whatever the server's clock zone. */
export function todayInNewYork(d: Date = new Date()): string {
    return d.toLocaleDateString("en-CA", { timeZone: "America/New_York" })
}

/** "5.2 h" under a day, "1.3 d" from a day up, "—" when unknown. */
export function formatHours(h: number | null | undefined): string {
    if (h === null || h === undefined || Number.isNaN(h)) return "—"
    if (h < 24) return `${h.toFixed(1)} h`
    return `${(h / 24).toFixed(1)} d`
}

/** ISO instant of midnight on the 1st of the current month in America/New_York. */
export function monthStartNewYork(d: Date = new Date()): string {
    const ym = todayInNewYork(d).slice(0, 7)
    for (const offset of ["-04:00", "-05:00"]) {
        const cand = new Date(`${ym}-01T00:00:00${offset}`)
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: "America/New_York",
            day: "2-digit",
            hour: "2-digit",
            hourCycle: "h23",
        }).formatToParts(cand)
        const day = parts.find((p) => p.type === "day")?.value
        const hour = parts.find((p) => p.type === "hour")?.value
        if (day === "01" && hour === "00") return cand.toISOString()
    }
    return new Date(`${ym}-01T00:00:00-05:00`).toISOString()
}
