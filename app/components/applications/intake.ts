// Pure intake logic for the new-application carousel: what a member wants help
// with. No React, no alias imports, so it runs under
// `node --experimental-strip-types`.

export type IntakePiece = "main_essay" | "supplementals" | "short_answers" | "resume" | "cover_letter" | "other"
export type IntakeStage = "not_started" | "notes" | "draft" | "almost_done"
export type IntakeFocus = "ideas" | "structure" | "word_limit" | "polish" | "voice"
export type CountablePiece = "main_essay" | "supplementals" | "short_answers"

export type Intake = {
    v: 1
    pieces: IntakePiece[]
    counts: Partial<Record<CountablePiece, number>>
    wordLimit: number | null
    stage: IntakeStage | null
    focus: IntakeFocus[]
    prompts: { label: string; text: string }[]
}

export const PIECES: { value: IntakePiece; label: string }[] = [
    { value: "main_essay", label: "Main essay / personal statement" },
    { value: "supplementals", label: "Supplemental essays" },
    { value: "short_answers", label: "Short answers" },
    { value: "resume", label: "Résumé or activities list" },
    { value: "cover_letter", label: "Cover letter" },
    { value: "other", label: "Something else" },
]

/**
 * The pieces the carousel offers today. Editors focus on the writing, so the
 * résumé and cover letter are hidden; they stay in PIECES so older requests
 * that picked them still parse and summarize.
 */
export const OFFERED_PIECES = PIECES.filter((p) => p.value !== "resume" && p.value !== "cover_letter")

export const STAGES: { value: IntakeStage; label: string }[] = [
    { value: "not_started", label: "Haven't started" },
    { value: "notes", label: "Notes or an outline" },
    { value: "draft", label: "Rough draft" },
    { value: "almost_done", label: "Almost done" },
]

export const FOCUSES: { value: IntakeFocus; label: string }[] = [
    { value: "ideas", label: "Ideas and story" },
    { value: "structure", label: "Structure" },
    { value: "word_limit", label: "Cutting to the word limit" },
    { value: "polish", label: "Grammar and polish" },
    { value: "voice", label: "Sounding like me" },
]

export const COUNTABLE: CountablePiece[] = ["main_essay", "supplementals", "short_answers"]

export const MAX_COUNT = 20
export const MAX_WORD_LIMIT = 5000
export const MAX_PROMPT_CHARS = 2000
export const MAX_PROMPTS = 30
/** The database CHECK is 20000 bytes; stay clear of it. */
export const MAX_INTAKE_BYTES = 18000

const STAGE_VALUES = new Set<string>(STAGES.map((p) => p.value))

export function isCountable(p: IntakePiece): p is CountablePiece {
    return p === "main_essay" || p === "supplementals" || p === "short_answers"
}

/** The slice of form state that intake needs. */
export type IntakeDraft = {
    pieces: IntakePiece[]
    /** True once the member has toggled a piece themselves; defaults stop applying. */
    piecesTouched: boolean
    counts: Partial<Record<CountablePiece, number>>
    wordLimit: string
    stage: IntakeStage | null
    focus: IntakeFocus[]
    /** Pasted prompts keyed by slot key (see essaySlots). */
    prompts: Record<string, string>
}

export const EMPTY_INTAKE_DRAFT: IntakeDraft = {
    pieces: [],
    piecesTouched: false,
    counts: {},
    wordLimit: "",
    stage: null,
    focus: [],
    prompts: {},
}

export function defaultsForType(appType: string): { pieces: IntakePiece[]; counts: Partial<Record<CountablePiece, number>> } {
    switch (appType) {
        case "college":
            return { pieces: ["main_essay", "supplementals"], counts: { main_essay: 1, supplementals: 3 } }
        case "internship":
            return { pieces: ["short_answers"], counts: { short_answers: 3 } }
        case "program":
            return { pieces: ["supplementals", "short_answers"], counts: { supplementals: 2, short_answers: 3 } }
        case "leadership":
            return { pieces: ["supplementals"], counts: { supplementals: 2 } }
        default:
            return { pieces: [], counts: {} }
    }
}

/** Applies a type's default pieces, unless the member already chose pieces. */
export function applyTypeDefaults<T extends IntakeDraft>(form: T, appType: string): T {
    if (form.piecesTouched) return form
    const d = defaultsForType(appType)
    return { ...form, pieces: d.pieces, counts: d.counts }
}

export function togglePiece<T extends IntakeDraft>(form: T, piece: IntakePiece): T {
    const on = form.pieces.includes(piece)
    const pieces = on ? form.pieces.filter((p) => p !== piece) : PIECES.map((p) => p.value).filter((p) => p === piece || form.pieces.includes(p))
    const counts = { ...form.counts }
    if (!on && isCountable(piece) && counts[piece] === undefined) counts[piece] = 1
    return { ...form, pieces, counts, piecesTouched: true }
}

export function hasCountable(pieces: IntakePiece[]): boolean {
    return pieces.some(isCountable)
}

export function clampInt(n: unknown, min: number, max: number): number | null {
    const x = typeof n === "number" ? n : typeof n === "string" && n.trim() !== "" ? Number(n) : NaN
    if (!Number.isFinite(x)) return null
    return Math.min(max, Math.max(min, Math.round(x)))
}

export type EssaySlot = { key: string; label: string; piece: CountablePiece; index: number }

/** One slot per counted essay or short answer, in a stable order, capped at MAX_PROMPTS. */
export function essaySlots(pieces: IntakePiece[], counts: Partial<Record<CountablePiece, number>>): EssaySlot[] {
    const out: EssaySlot[] = []
    const names: Record<CountablePiece, [string, string]> = {
        main_essay: ["Main essay", "Main essay"],
        supplementals: ["Supplemental essay", "Supplemental essay"],
        short_answers: ["Short answer", "Short answer"],
    }
    for (const piece of COUNTABLE) {
        if (!pieces.includes(piece)) continue
        const n = clampInt(counts[piece] ?? 1, 0, MAX_COUNT) ?? 0
        for (let i = 1; i <= n; i++) {
            const base = names[piece][0]
            const label = piece === "main_essay" && n === 1 ? base : `${base} ${i}`
            out.push({ key: `${piece}-${i}`, label, piece, index: i })
            if (out.length >= MAX_PROMPTS) return out
        }
    }
    return out
}

function byteLength(s: string): number {
    return new TextEncoder().encode(s).length
}

/** True when every visible prompt fits under the DB size CHECK once serialized. */
export function promptsFit(form: IntakeDraft): boolean {
    return byteLength(JSON.stringify(buildIntakeUnbounded(form))) <= MAX_INTAKE_BYTES
}

/** Sanitizes the draft into a storable Intake. */
export function buildIntake(form: IntakeDraft): Intake {
    const intake = buildIntakeUnbounded(form)
    // Last-resort guard against the DB size CHECK (validation should have caught it).
    while (intake.prompts.length > 0 && byteLength(JSON.stringify(intake)) > MAX_INTAKE_BYTES) {
        intake.prompts.pop()
    }
    return intake
}

function buildIntakeUnbounded(form: IntakeDraft): Intake {
    const seen = new Set<IntakePiece>()
    const pieces: IntakePiece[] = []
    for (const p of PIECES.map((x) => x.value)) {
        if (form.pieces.includes(p) && !seen.has(p)) {
            seen.add(p)
            pieces.push(p)
        }
    }
    const counts: Intake["counts"] = {}
    for (const c of COUNTABLE) {
        if (pieces.includes(c)) counts[c] = clampInt(form.counts[c] ?? 1, 0, MAX_COUNT) ?? 1
    }
    const wordLimit = clampInt(form.wordLimit, 1, MAX_WORD_LIMIT)
    const focus = FOCUSES.map((f) => f.value).filter((f) => form.focus.includes(f))
    const prompts: Intake["prompts"] = []
    for (const slot of essaySlots(pieces, counts)) {
        const text = (form.prompts[slot.key] ?? "").trim().slice(0, MAX_PROMPT_CHARS)
        if (text) prompts.push({ label: slot.label, text })
    }
    const intake: Intake = {
        v: 1,
        pieces,
        counts,
        wordLimit,
        stage: form.stage && STAGE_VALUES.has(form.stage) ? form.stage : null,
        focus,
        prompts,
    }
    return intake
}

function plural(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`
}

/** Short human lines for editors, e.g. "1 main essay, 3 supplemental essays · ~650 words". */
export function summarizeIntake(intake: Intake, typeLabel?: string): string[] {
    const lines: string[] = []
    const parts: string[] = []
    for (const p of intake.pieces) {
        if (p === "main_essay") {
            const n = intake.counts.main_essay ?? 1
            if (n > 0) parts.push(plural(n, "main essay", "main essays"))
        } else if (p === "supplementals") {
            const n = intake.counts.supplementals ?? 1
            if (n > 0) parts.push(plural(n, "supplemental essay", "supplemental essays"))
        } else if (p === "short_answers") {
            const n = intake.counts.short_answers ?? 1
            if (n > 0) parts.push(plural(n, "short answer", "short answers"))
        } else if (p === "resume") parts.push("résumé or activities list")
        else if (p === "cover_letter") parts.push("cover letter")
        else parts.push("something else")
    }
    const head = [typeLabel, parts.join(", ") || null, intake.wordLimit ? `~${intake.wordLimit} words` : null].filter(
        (x): x is string => Boolean(x)
    )
    if (head.length > 0) lines.push(head.join(" · "))
    const stage = STAGES.find((s) => s.value === intake.stage)
    if (stage) lines.push(`Stage: ${stage.label}`)
    if (intake.focus.length > 0) {
        lines.push(`Focus: ${intake.focus.map((f) => FOCUSES.find((x) => x.value === f)?.label ?? f).join(", ")}`)
    }
    return lines
}

/** Defensive parse of a jsonb value from the database. */
export function parseIntake(raw: unknown): Intake | null {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
    const o = raw as Record<string, unknown>
    if (o.v !== 1) return null
    const pieces = Array.isArray(o.pieces)
        ? PIECES.map((p) => p.value).filter((p) => (o.pieces as unknown[]).includes(p))
        : []
    const counts: Intake["counts"] = {}
    if (typeof o.counts === "object" && o.counts !== null && !Array.isArray(o.counts)) {
        const c = o.counts as Record<string, unknown>
        for (const k of COUNTABLE) {
            const n = clampInt(c[k], 0, MAX_COUNT)
            if (n !== null && pieces.includes(k)) counts[k] = n
        }
    }
    const stage = typeof o.stage === "string" && STAGE_VALUES.has(o.stage) ? (o.stage as IntakeStage) : null
    const focus = Array.isArray(o.focus)
        ? FOCUSES.map((f) => f.value).filter((f) => (o.focus as unknown[]).includes(f))
        : []
    const prompts: Intake["prompts"] = []
    if (Array.isArray(o.prompts)) {
        for (const p of o.prompts.slice(0, MAX_PROMPTS)) {
            if (typeof p !== "object" || p === null) continue
            const { label, text } = p as Record<string, unknown>
            if (typeof label !== "string" || typeof text !== "string") continue
            const t = text.trim().slice(0, MAX_PROMPT_CHARS)
            if (t) prompts.push({ label: label.trim().slice(0, 100), text: t })
        }
    }
    return { v: 1, pieces, counts, wordLimit: clampInt(o.wordLimit, 1, MAX_WORD_LIMIT), stage, focus, prompts }
}

// Endowed + front-loaded progress: never shows step counts.
export function displayedProgress(done: number, total: number): number {
    const t = total <= 0 ? 0 : Math.min(1, Math.max(0, done / total))
    return 0.1 + 0.9 * (1 - (1 - t) ** 2)
}
