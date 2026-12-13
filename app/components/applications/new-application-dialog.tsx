"use client"

import * as React from "react"
import { Check, Copy, FileText, ArrowLeft, ArrowRight, Minus, Plus } from "lucide-react"
import { Button } from "@/app/components/ui/button"
import { Input } from "@/app/components/ui/input"
import { Textarea } from "@/app/components/ui/textarea"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/app/components/ui/dialog"
import { getSupaBrowserClient } from "@/lib/supabase/client"
import type { Database } from "@/types/supabase"
import { useReducedMotion } from "./parts"
import { APP_TYPES, APP_TYPE_VALUES } from "@/lib/application-types"
import {
    EMPTY_FORM,
    activeSlides,
    isGoogleDocUrl,
    localISODate,
    normalizeUrl,
    safeHref,
    validateSlide,
    type AppRow,
    type FormState,
    type SlideId,
} from "./application-logic"
import {
    COUNTABLE,
    FOCUSES,
    MAX_COUNT,
    MAX_PROMPT_CHARS,
    PIECES,
    STAGES,
    applyTypeDefaults,
    buildIntake,
    displayedProgress,
    essaySlots,
    togglePiece,
    type CountablePiece,
    type IntakeFocus,
    type IntakePiece,
} from "./intake"

const ROW_COLUMNS =
    "id, member_id, app_type, title, application_url, deadline, contact_email, notes, doc_source, doc_url, status, editor_id, created_at, intake"

type Props = {
    open: boolean
    onOpenChange: (open: boolean) => void
    defaultEmail: string
    driveEnabled: boolean
    now: Date
    onSaved: (row: AppRow) => void
}

export function NewApplicationDialog({ open, onOpenChange, ...rest }: Props) {
    // While the row is being saved or the doc created, closing would strand the
    // member without the doc link, so Escape, overlay clicks and the X are blocked.
    const [busy, setBusy] = React.useState(false)
    return (
        <Dialog open={open} onOpenChange={(o) => (o || !busy) && onOpenChange(o)}>
            <DialogContent
                className="min-h-[28rem] content-start sm:max-w-xl"
                showCloseButton={!busy}
                onOpenAutoFocus={(e) => e.preventDefault()}
                onEscapeKeyDown={(e) => busy && e.preventDefault()}
                onPointerDownOutside={(e) => busy && e.preventDefault()}
                onInteractOutside={(e) => busy && e.preventDefault()}
            >
                {/* Mounted only while open so every opening starts at slide 1. */}
                {open && <Flow {...rest} onBusy={setBusy} close={() => onOpenChange(false)} />}
            </DialogContent>
        </Dialog>
    )
}

type Phase = "idle" | "saving" | "creating" | "ready" | "failed" | "confirmed"

function Flow({

    defaultEmail,
    driveEnabled,
    now,
    onSaved,
    close,
    onBusy,
}: Omit<Props, "open" | "onOpenChange"> & { close: () => void; onBusy: (busy: boolean) => void }) {
    const [step, setStep] = React.useState<SlideId | "result">("type")
    const [form, setForm] = React.useState<FormState>({
        ...EMPTY_FORM,
        email: defaultEmail,
        // Without Drive there is no "create for me" route; the own-doc link is required.
        docSource: driveEnabled ? "" : "own",
    })
    const [error, setError] = React.useState<string | null>(null)
    const [phase, setPhase] = React.useState<Phase>("idle")
    const [row, setRow] = React.useState<AppRow | null>(null)
    const [docUrl, setDocUrl] = React.useState<string | null>(null)
    const [shareError, setShareError] = React.useState(false)
    const [failCode, setFailCode] = React.useState<string | null>(null)
    const [copied, setCopied] = React.useState(false)
    const slideRef = React.useRef<HTMLDivElement>(null)
    const resultRef = React.useRef<HTMLDivElement>(null)

    const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
        setForm((f) => ({ ...f, [k]: v }))
        setError(null)
    }
    const update = (fn: (f: FormState) => FormState) => {
        setForm(fn)
        setError(null)
    }

    // Put focus on the slide's input (or selected tile) whenever the slide changes.
    React.useEffect(() => {
        const id = requestAnimationFrame(() => {
            const root = slideRef.current
            if (!root) return
            const target =
                root.querySelector<HTMLElement>("input[type=radio]:checked") ??
                root.querySelector<HTMLElement>("[data-autofocus]") ??
                root.querySelector<HTMLElement>("input[type=radio]")
            target?.focus({ preventScroll: true })
        })
        return () => cancelAnimationFrame(id)
    }, [step])

    // Report in-flight work to the dialog shell (blocks closing).
    React.useEffect(() => {
        onBusy(phase === "saving" || phase === "creating")
        return () => onBusy(false)
    }, [phase, onBusy])

    // After submit, move focus to the result's primary control.
    React.useEffect(() => {
        if (phase !== "ready" && phase !== "failed" && phase !== "confirmed") return
        const id = requestAnimationFrame(() => {
            resultRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true })
        })
        return () => cancelAnimationFrame(id)
    }, [phase])

    // Arrow/Home/End only move focus inside a radio group; browsers fire a
    // click for them, which must not advance.
    const navKeyDown = React.useRef(false)

    // Validates exactly like the Next button. Takes the form explicitly so a tile
    // click can advance before React has applied its own selection to state.
    const active = activeSlides(form)
    const lastSlide = active[active.length - 1]

    const advance = (f: FormState) => {
        if (step === "result") return
        const slides = activeSlides(f)
        const problem = validateSlide(step, f, now, APP_TYPE_VALUES)
        if (problem) {
            setError(problem)
            return
        }
        const at = slides.indexOf(step)
        if (at < 0) return
        if (at < slides.length - 1) {
            setStep(slides[at + 1])
            setError(null)
        } else {
            void submit(f)
        }
    }

    const next = () => advance(form)

    // A tile click jumps straight to the next slide. A click that belongs to a
    // slide that is no longer current (a fast double click) is ignored.
    const onPick = (slide: SlideId, key: "appType" | "docSource" | "stage", value: string) => {
        if (navKeyDown.current || slide !== step) return
        if (key === "appType") advance(applyTypeDefaults({ ...form, appType: value }, value))
        else advance({ ...form, [key]: value })
    }

    const back = () => {
        setError(null)
        if (step === "result") return
        const at = active.indexOf(step)
        if (at > 0) setStep(active[at - 1])
    }

    async function submit(f: FormState = form) {
        // Re-check every active slide; a back-and-forth edit could have left one invalid.
        for (const id of activeSlides(f)) {
            const problem = validateSlide(id, f, now, APP_TYPE_VALUES)
            if (problem) {
                setStep(id)
                setError(problem)
                return
            }
        }
        const form = f
        setPhase("saving")
        setStep("result")
        const supabase = getSupaBrowserClient()
        const own = form.docSource === "own"
        // member_id is deliberately not sent: the BEFORE INSERT trigger pins it
        // to auth.uid(). The generated Insert type still lists it as required.
        const payload: Omit<Database["public"]["Tables"]["application_requests"]["Insert"], "member_id"> = {
            app_type: form.appType,
            title: form.title.trim(),
            application_url: form.url.trim() ? normalizeUrl(form.url) : null,
            deadline: form.noDeadline ? null : form.deadline,
            contact_email: form.email.trim(),
            notes: form.notes.trim() || null,
            doc_source: own ? "own" : "created",
            doc_url: own ? normalizeUrl(form.ownDocUrl) : null,
            intake: buildIntake(form),
        }
        const { data, error: insertError } = await supabase
            .from("application_requests")
            .insert(payload as Database["public"]["Tables"]["application_requests"]["Insert"])
            .select(ROW_COLUMNS)
            .single()

        if (insertError || !data) {
            setStep(lastSlide)
            setPhase("idle")
            setError("We could not save your application. Check your connection and try again.")
            return
        }
        const saved: AppRow = { ...data, editor: null, member: null }
        setRow(saved)
        onSaved(saved)

        if (own) {
            setPhase("confirmed")
            return
        }
        await createDoc(saved)
    }

    async function createDoc(saved: AppRow) {
        // A hung request must not leave the member watching a bar forever. A timed-out
        // create ends in the failed state, whose "Try again" re-posts (the route reuses an
        // existing file) and whose own-doc route always works.
        const controller = new AbortController()
        const timeout = window.setTimeout(() => controller.abort(), 30_000)
        setPhase("creating")
        setFailCode(null)
        try {
            const res = await fetch("/api/applications/create-doc", {
                signal: controller.signal,
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ requestId: saved.id }),
            })
            const json: { docUrl?: string; error?: string; shareError?: unknown } = await res
                .json()
                .catch(() => ({}))
            if (!res.ok || json.error || !json.docUrl) {
                setFailCode(json.error ?? "failed")
                setPhase("failed")
                return
            }
            setDocUrl(json.docUrl)
            setShareError(Boolean(json.shareError))
            onSaved({ ...saved, doc_url: json.docUrl })
            setPhase("ready")
            try {
                await navigator.clipboard.writeText(json.docUrl)
                setCopied(true)
            } catch {
                setCopied(false)
            }
        } catch {
            setFailCode(controller.signal.aborted ? "timeout" : "network")
            setPhase("failed")
        } finally {
            window.clearTimeout(timeout)
        }
    }

    const onFormKeyDown = (e: React.KeyboardEvent) => {
        navKeyDown.current = /^(Arrow(Up|Down|Left|Right)|Home|End)$/.test(e.key)
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && step === lastSlide) {
            e.preventDefault()
            next()
        }
    }

    const questionStep = step !== "result"
    const titles: Record<SlideId, string> = {
        type: "What kind of application?",
        pieces: "What's included?",
        stage: "Where are you starting from?",
        focus: "What should your editor focus on?",
        title: "What is it called?",
        due: "When is it due?",
        counts: "How many?",
        email: "Where should we email you?",
        share: "How do you want to share your work?",
        prompts: "Paste your prompts",
        notes: "Anything else for your editor?",
    }

    // Progress never moves backward: skipping or adding a slide, or pressing Back,
    // keeps the bar at its high-water mark.
    const position = step === "result" ? 0 : Math.max(0, active.indexOf(step))
    const computedPct = Math.round(displayedProgress(position, active.length) * 100)
    const [highWater, setHighWater] = React.useState(0)
    if (computedPct > highWater) setHighWater(computedPct)
    const pct = Math.max(highWater, computedPct)
    // The label follows where the member actually is, so Back to slide 1 never says "Almost done".
    const milestone = computedPct >= 85 ? "Almost done" : computedPct >= 50 ? "Halfway there" : position > 0 ? "Off to a good start" : ""

    return (
        <>
            <DialogHeader>
                {questionStep ? (
                    <>
                        <div className="flex items-center gap-3 pr-10">
                            <div
                                className="h-2 flex-1 border border-border"
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={pct}
                                aria-valuetext={`${pct}% complete`}
                                aria-label="Progress"
                            >
                                <div
                                    className="h-full bg-foreground motion-safe:transition-[width] duration-500 ease-out"
                                    style={{ width: `${pct}%` }}
                                />
                            </div>
                            <p className="w-9 text-right font-mono text-xs text-muted-foreground">{pct}%</p>
                        </div>
                        <p className="h-4 font-mono text-xs text-muted-foreground" aria-hidden>
                            {milestone}
                        </p>
                        <p className="sr-only" aria-live="polite">{`${pct}% complete`}</p>
                        <DialogTitle className="text-2xl">{titles[step]}</DialogTitle>
                    </>
                ) : (
                    <DialogTitle className="text-2xl">
                        {phase === "saving" || phase === "creating" ? "Setting things up" : "Application submitted"}
                    </DialogTitle>
                )}
                <DialogDescription className="sr-only">New application form</DialogDescription>
            </DialogHeader>

            {questionStep ? (
                <form
                    onSubmit={(e) => {
                        e.preventDefault()
                        next()
                    }}
                    onKeyDown={onFormKeyDown}
                    onKeyUp={() => {
                        navKeyDown.current = false
                    }}
                    onPointerDown={() => {
                        navKeyDown.current = false
                    }}
                    className="flex flex-col gap-6"
                    noValidate
                >
                    <div
                        key={step}
                        ref={slideRef}
                        className="min-h-48 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-2 motion-safe:duration-200"
                    >
                        <Slide
                            step={step}
                            form={form}
                            set={set}
                            update={update}
                            error={error}
                            now={now}
                            driveEnabled={driveEnabled}
                            onPick={onPick}
                        />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                        <Button type="button" variant="ghost" onClick={back} disabled={position === 0}>
                            <ArrowLeft aria-hidden /> Back
                        </Button>
                        <Button type="submit">
                            {step === lastSlide ? "Submit" : "Next"}
                            {step !== lastSlide && <ArrowRight aria-hidden />}
                        </Button>
                    </div>
                </form>
            ) : (
                <div ref={resultRef}>
                <Result
                    phase={phase}
                    row={row}
                    docUrl={docUrl}
                    shareError={shareError}
                    failCode={failCode}
                    copied={copied}
                    email={form.email.trim()}
                    onCopy={async () => {
                        if (!docUrl) return
                        try {
                            await navigator.clipboard.writeText(docUrl)
                            setCopied(true)
                        } catch {
                            setCopied(false)
                        }
                    }}
                    onUseOwn={async (url) => {
                        if (!row) return false
                        const { data: updated, error: updateError } = await getSupaBrowserClient()
                            .from("application_requests")
                            .update({ doc_source: "own", doc_url: normalizeUrl(url) })
                            .eq("id", row.id)
                            .select("id")
                        // 0 rows means RLS filtered it out (already claimed, or not ours).
                        if (updateError || !updated || updated.length === 0) return false
                        onSaved({ ...row, doc_source: "own", doc_url: normalizeUrl(url) })
                        setPhase("confirmed")
                        return true
                    }}
                    onRetry={() => row && void createDoc(row)}
                    onClose={close}
                />
                </div>
            )}
        </>
    )
}

// ---------------------------------------------------------------------------

type SlideProps = {
    step: SlideId
    form: FormState
    set: <K extends keyof FormState>(k: K, v: FormState[K]) => void
    update: (fn: (f: FormState) => FormState) => void
    error: string | null
    now: Date
    driveEnabled: boolean
    /** Called when the user actively picks a single-choice tile; the dialog advances at once. */
    onPick: (slide: SlideId, key: "appType" | "docSource" | "stage", value: string) => void
}

function FieldError({ id, message }: { id: string; message: string | null }) {
    if (!message) return null
    return (
        <p id={id} role="alert" className="mt-2 text-sm text-destructive motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
            {message}
        </p>
    )
}

function Tile({
    name,
    value,
    checked,
    onChange,
    onPick,
    title,
    children,
}: {
    name: string
    value: string
    checked: boolean
    onChange: () => void
    onPick?: () => void
    title: string
    children?: React.ReactNode
}) {
    return (
        <label className="relative block cursor-pointer">
            <input
                type="radio"
                name={name}
                value={value}
                checked={checked}
                onChange={onChange}
                onClick={onPick}
                className="peer sr-only"
            />
            <span className="block h-full border border-border p-3 transition-colors hover:bg-muted peer-checked:border-2 peer-checked:bg-muted peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50">
                <span className="flex items-center justify-between gap-2 font-semibold">
                    {title}
                    {checked && <Check className="size-4" aria-hidden />}
                </span>
                {children && <span className="mt-1 block text-xs text-muted-foreground">{children}</span>}
            </span>
        </label>
    )
}

function Slide({ step, form, set, update, error, now, driveEnabled, onPick }: SlideProps) {
    const errId = `slide-error-${step}`
    const invalid = error ? { "aria-invalid": true, "aria-describedby": errId } : {}

    switch (step) {
        case "type":
            return (
                <fieldset>
                    <legend className="sr-only">Kind of application</legend>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {APP_TYPES.map((t) => (
                            <Tile
                                key={t.value}
                                name="app-type"
                                value={t.value}
                                title={t.label}
                                checked={form.appType === t.value}
                                onChange={() => update((f) => applyTypeDefaults({ ...f, appType: t.value }, t.value))}
                                onPick={() => onPick("type", "appType", t.value)}
                            >
                                {t.hint}
                            </Tile>
                        ))}
                    </div>
                    <FieldError id={errId} message={error} />
                </fieldset>
            )
        case "pieces":
            return (
                <fieldset>
                    <legend className="sr-only">What is included</legend>
                    <p className="mb-3 text-sm text-muted-foreground">Pick everything you need help with.</p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {PIECES.map((p, i) => (
                            <ChipToggle
                                key={p.value}
                                label={p.label}
                                checked={form.pieces.includes(p.value)}
                                autoFocus={i === 0}
                                onChange={() => update((f) => togglePiece(f, p.value as IntakePiece))}
                            />
                        ))}
                    </div>
                    <FieldError id={errId} message={error} />
                </fieldset>
            )
        case "stage":
            return (
                <fieldset>
                    <legend className="sr-only">Where you are starting from</legend>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {STAGES.map((st) => (
                            <Tile
                                key={st.value}
                                name="stage"
                                value={st.value}
                                title={st.label}
                                checked={form.stage === st.value}
                                onChange={() => set("stage", st.value)}
                                onPick={() => onPick("stage", "stage", st.value)}
                            />
                        ))}
                    </div>
                    <FieldError id={errId} message={error} />
                </fieldset>
            )
        case "focus":
            return (
                <fieldset>
                    <legend className="sr-only">Editor focus</legend>
                    <p className="mb-3 text-sm text-muted-foreground">Optional. Pick any that apply, or skip.</p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {FOCUSES.map((fo, i) => (
                            <ChipToggle
                                key={fo.value}
                                label={fo.label}
                                checked={form.focus.includes(fo.value)}
                                autoFocus={i === 0}
                                onChange={() =>
                                    update((f) => ({
                                        ...f,
                                        focus: f.focus.includes(fo.value)
                                            ? f.focus.filter((x) => x !== fo.value)
                                            : [...f.focus, fo.value as IntakeFocus],
                                    }))
                                }
                            />
                        ))}
                    </div>
                    <FieldError id={errId} message={error} />
                </fieldset>
            )
        case "counts": {
            const countable = COUNTABLE.filter((c) => form.pieces.includes(c))
            return (
                <div className="flex flex-col gap-4">
                    {countable.map((c, i) => (
                        <Stepper
                            key={c}
                            piece={c}
                            value={form.counts[c] ?? 1}
                            autoFocus={i === 0}
                            onChange={(n) => update((f) => ({ ...f, counts: { ...f.counts, [c]: n } }))}
                        />
                    ))}
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="app-word-limit" className="text-sm font-medium">
                            Typical word limit <span className="font-normal text-muted-foreground">(optional)</span>
                        </label>
                        <Input
                            id="app-word-limit"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={5000}
                            value={form.wordLimit}
                            placeholder="650"
                            onChange={(e) => set("wordLimit", e.target.value)}
                            {...invalid}
                        />
                    </div>
                    <FieldError id={errId} message={error} />
                </div>
            )
        }
        case "prompts": {
            const slots = essaySlots(form.pieces, form.counts)
            return (
                <div className="flex max-h-[50vh] flex-col gap-4 overflow-y-auto pr-1">
                    <p className="text-sm text-muted-foreground">
                        Optional. We put these in your doc. You can also paste them there later.
                    </p>
                    {slots.map((slot, i) => (
                        <div key={slot.key} className="flex flex-col gap-1.5">
                            <label htmlFor={`prompt-${slot.key}`} className="text-sm font-medium">
                                {slot.label}
                            </label>
                            <Textarea
                                id={`prompt-${slot.key}`}
                                data-autofocus={i === 0 ? true : undefined}
                                rows={3}
                                maxLength={MAX_PROMPT_CHARS}
                                value={form.prompts[slot.key] ?? ""}
                                onChange={(e) => update((f) => ({ ...f, prompts: { ...f.prompts, [slot.key]: e.target.value } }))}
                            />
                        </div>
                    ))}
                    <FieldError id={errId} message={error} />
                </div>
            )
        }
        case "title":
            return (
                <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="app-title" className="text-sm font-medium">
                            Name of the application
                        </label>
                        <Input
                            id="app-title"
                            data-autofocus
                            value={form.title}
                            maxLength={200}
                            placeholder="Google STEP internship"
                            onChange={(e) => set("title", e.target.value)}
                            {...invalid}
                        />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="app-url" className="text-sm font-medium">
                            Link to the application <span className="font-normal text-muted-foreground">(optional)</span>
                        </label>
                        <Input
                            id="app-url"
                            inputMode="url"
                            value={form.url}
                            placeholder="https://careers.example.com/apply"
                            onChange={(e) => set("url", e.target.value)}
                            {...invalid}
                        />
                    </div>
                    <FieldError id={errId} message={error} />
                </div>
            )
        case "due":
            return (
                <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="app-deadline" className="text-sm font-medium">
                            Deadline
                        </label>
                        <Input
                            id="app-deadline"
                            data-autofocus
                            type="date"
                            min={localISODate(now)}
                            value={form.deadline}
                            disabled={form.noDeadline}
                            onChange={(e) => set("deadline", e.target.value)}
                            {...invalid}
                        />
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <input
                            type="checkbox"
                            checked={form.noDeadline}
                            onChange={(e) => set("noDeadline", e.target.checked)}
                            className="size-4 accent-[var(--accent)]"
                        />
                        No fixed deadline
                    </label>
                    <FieldError id={errId} message={error} />
                </div>
            )
        case "email":
            return (
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="app-email" className="text-sm font-medium">
                        Your email
                    </label>
                    <Input
                        id="app-email"
                        data-autofocus
                        type="email"
                        autoComplete="email"
                        value={form.email}
                        placeholder="you@stuy.edu"
                        onChange={(e) => set("email", e.target.value)}
                        {...invalid}
                    />
                    <p className="text-xs text-muted-foreground">
                        Use your Stuy email. We&apos;ll share the doc here and contact you when editing is done.
                    </p>
                    <FieldError id={errId} message={error} />
                </div>
            )
        case "share":
            return (
                <fieldset className="flex flex-col gap-3">
                    <legend className="sr-only">How to share your work</legend>
                    {!driveEnabled && (
                        <p className="text-sm text-muted-foreground">
                            Create your own Google Doc and paste your prompts and responses into it. Your editor works
                            from your link, so it is required.
                        </p>
                    )}
                    <div className={`grid grid-cols-1 gap-2 ${driveEnabled ? "sm:grid-cols-2" : ""}`}>
                        {driveEnabled && (
                            <Tile
                                name="doc-source"
                                value="created"
                                title="Create a Google Doc for me"
                                checked={form.docSource === "created"}
                                onChange={() => set("docSource", "created")}
                                onPick={() => onPick("share", "docSource", "created")}
                            >
                                We create it and share it to your email. You paste your prompts and responses in.
                            </Tile>
                        )}
                        <Tile
                            name="doc-source"
                            value="own"
                            title="I'll use my own doc"
                            checked={form.docSource === "own"}
                            onChange={() => set("docSource", "own")}
                        >
                            You create the doc and send us the link.
                        </Tile>
                    </div>
                    {form.docSource === "own" && (
                        <div className="flex flex-col gap-1.5 border border-border p-3 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
                            <p className="text-xs text-muted-foreground">
                                Create your own Google Doc, set link sharing to &ldquo;Anyone with the link:
                                Commenter&rdquo;, then paste the link here. The link is required.
                            </p>
                            <label htmlFor="own-doc" className="text-sm font-medium">
                                Link to your doc
                            </label>
                            <Input
                                id="own-doc"
                                data-autofocus
                                inputMode="url"
                                value={form.ownDocUrl}
                                placeholder="https://docs.google.com/document/d/…"
                                onChange={(e) => set("ownDocUrl", e.target.value)}
                                {...invalid}
                            />
                        </div>
                    )}
                    <FieldError id={errId} message={error} />
                </fieldset>
            )
        case "notes":
            return (
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="app-notes" className="text-sm font-medium">
                        Notes for your editor <span className="font-normal text-muted-foreground">(optional)</span>
                    </label>
                    <Textarea
                        id="app-notes"
                        data-autofocus
                        rows={5}
                        maxLength={4000}
                        value={form.notes}
                        placeholder="Word limits, what you are worried about, what you want help with."
                        onChange={(e) => set("notes", e.target.value)}
                        {...invalid}
                    />
                    <p className="text-xs text-muted-foreground">Press Ctrl or Cmd + Enter to submit.</p>
                    <FieldError id={errId} message={error} />
                </div>
            )
    }
}

function ChipToggle({
    label,
    checked,
    onChange,
    autoFocus,
}: {
    label: string
    checked: boolean
    onChange: () => void
    autoFocus?: boolean
}) {
    return (
        <label className="relative block cursor-pointer">
            <input
                type="checkbox"
                checked={checked}
                onChange={onChange}
                data-autofocus={autoFocus ? true : undefined}
                className="peer sr-only"
            />
            <span className="flex h-full items-center justify-between gap-2 border border-border p-3 text-sm font-semibold transition-colors hover:bg-muted peer-checked:border-2 peer-checked:bg-muted peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50">
                {label}
                {checked && <Check className="size-4" aria-hidden />}
            </span>
        </label>
    )
}

const PIECE_NOUN: Record<CountablePiece, { one: string; many: string }> = {
    main_essay: { one: "main essay", many: "main essays" },
    supplementals: { one: "supplemental essay", many: "supplemental essays" },
    short_answers: { one: "short answer", many: "short answers" },
}

function Stepper({
    piece,
    value,
    onChange,
    autoFocus,
}: {
    piece: CountablePiece
    value: number
    onChange: (n: number) => void
    autoFocus?: boolean
}) {
    const noun = PIECE_NOUN[piece]
    const label = PIECES.find((p) => p.value === piece)?.label ?? noun.many
    return (
        <div className="flex items-center justify-between gap-3 border border-border p-3">
            <span id={`count-${piece}`} className="text-sm font-medium">
                {label}
            </span>
            <div className="flex items-center gap-2" role="group" aria-labelledby={`count-${piece}`}>
                <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label={`Fewer ${noun.many}`}
                    disabled={value <= 0}
                    onClick={() => onChange(Math.max(0, value - 1))}
                >
                    <Minus aria-hidden />
                </Button>
                <output className="w-8 text-center font-mono text-sm" aria-live="polite">
                    {value}
                </output>
                <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    data-autofocus={autoFocus ? true : undefined}
                    aria-label={`More ${noun.many}`}
                    disabled={value >= MAX_COUNT}
                    onClick={() => onChange(Math.min(MAX_COUNT, value + 1))}
                >
                    <Plus aria-hidden />
                </Button>
            </div>
        </div>
    )
}

// ---------------------------------------------------------------------------

function DocProgress({ finished }: { finished: boolean }) {
    const [pct, setPct] = React.useState(4)
    React.useEffect(() => {
        const id = requestAnimationFrame(() => setPct(88))
        return () => cancelAnimationFrame(id)
    }, [])
    const reduced = useReducedMotion()
    // Reduced motion: no creep, a static half bar until the result arrives.
    const width = finished ? 100 : reduced ? 50 : pct
    return (
        <div
            className="h-3 w-full border border-border"
            role="progressbar"
            aria-label="Creating your Google Doc"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(width)}
        >
            <div
                className="h-full bg-foreground ease-out motion-reduce:transition-none"
                style={{
                    width: `${width}%`,
                    transitionProperty: reduced ? "none" : "width",
                    transitionDuration: reduced ? "0s" : finished ? "300ms" : "18s",
                }}
            />
        </div>
    )
}

function Result({
    phase,
    row,
    docUrl,
    shareError,
    failCode,
    copied,
    email,
    onCopy,
    onUseOwn,
    onRetry,
    onClose,
}: {
    phase: Phase
    row: AppRow | null
    docUrl: string | null
    shareError: boolean
    failCode: string | null
    copied: boolean
    email: string
    onCopy: () => void
    onUseOwn: (url: string) => Promise<boolean>
    onRetry: () => void
    onClose: () => void
}) {
    const [ownUrl, setOwnUrl] = React.useState("")
    const [ownError, setOwnError] = React.useState<string | null>(null)
    const [busy, setBusy] = React.useState(false)

    if (phase === "saving" || phase === "creating" || phase === "idle") {
        return (
            <div className="flex flex-col gap-4" aria-busy="true">
                <DocProgress finished={false} />
                <p className="text-sm">
                    {phase === "saving" ? "Saving your application…" : "Creating your Google Doc…"}
                </p>
                <p className="text-xs text-muted-foreground">This usually takes a few seconds.</p>
            </div>
        )
    }

    const href = safeHref(docUrl)
    if (phase === "ready" && href) {
        return (
            <div className="flex flex-col gap-4">
                <DocProgress finished />
                <p className="text-sm">
                    <b>{row?.title}</b> is in the queue. Your doc is ready.
                </p>
                <Button size="lg" className="h-12 text-base" asChild>
                    <a href={href} data-autofocus target="_blank" rel="noopener noreferrer">
                        <FileText aria-hidden /> Open your doc
                    </a>
                </Button>
                <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                    {copied ? (
                        <>
                            <Check className="size-4" aria-hidden /> Link copied
                        </>
                    ) : (
                        <Button type="button" variant="outline" size="sm" onClick={onCopy}>
                            <Copy aria-hidden /> Copy link
                        </Button>
                    )}
                </p>
                <p className="border border-border p-3 text-sm">Paste your prompts and responses into the doc.</p>
                {shareError && (
                    <p className="border border-destructive p-3 text-sm text-destructive" role="alert">
                        We could not share the doc to {email}. School accounts sometimes block outside shares. Open the
                        link above to use it now, and reply with a personal Gmail address so we can share it there.
                    </p>
                )}
                <div className="flex justify-end">
                    <Button onClick={onClose}>Done</Button>
                </div>
            </div>
        )
    }

    if (phase === "failed") {
        const notConfigured = failCode === "drive_not_configured"
        return (
            <div className="flex flex-col gap-4 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200">
                <p className="text-sm">
                    <b>{row?.title}</b> is saved and in the queue, but{" "}
                    {notConfigured
                        ? "automatic doc creation is not set up yet."
                        : "we could not create the Google Doc."}{" "}
                    Use your own doc instead:
                </p>
                <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
                    <li>Create a separate Google Doc.</li>
                    <li>Open Share and set General access to &ldquo;Anyone with the link&rdquo;, role Commenter.</li>
                    <li>Paste the link below.</li>
                </ol>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="fallback-doc" className="text-sm font-medium">
                        Link to your doc
                    </label>
                    <Input
                        id="fallback-doc"
                        data-autofocus
                        inputMode="url"
                        value={ownUrl}
                        placeholder="https://docs.google.com/document/d/…"
                        onChange={(e) => {
                            setOwnUrl(e.target.value)
                            setOwnError(null)
                        }}
                        aria-invalid={ownError ? true : undefined}
                        aria-describedby={ownError ? "fallback-error" : undefined}
                    />
                    {ownError && (
                        <p id="fallback-error" role="alert" className="text-sm text-destructive">
                            {ownError}
                        </p>
                    )}
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                    <div className="flex gap-2">
                        {!notConfigured && (
                            <Button variant="outline" onClick={onRetry}>
                                Try again
                            </Button>
                        )}
                        <Button variant="ghost" onClick={onClose}>
                            Skip for now
                        </Button>
                    </div>
                    <Button
                        disabled={busy}
                        onClick={async () => {
                            if (!isGoogleDocUrl(normalizeUrl(ownUrl))) {
                                setOwnError("Paste a Google Docs link (docs.google.com).")
                                return
                            }
                            setBusy(true)
                            const ok = await onUseOwn(ownUrl)
                            setBusy(false)
                            if (!ok) setOwnError("We could not save that link. Try again.")
                        }}
                    >
                        Use my own doc
                    </Button>
                </div>
            </div>
        )
    }

    // confirmed (own doc route, or fallback saved)
    return (
        <div className="flex flex-col gap-4 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200">
            <p className="text-sm">
                <b>{row?.title}</b> is in the queue. A volunteer editor will pick it up, and you&apos;ll see the status
                change here.
            </p>
            <p className="border border-border p-3 text-sm">
                Keep your doc&apos;s sharing on &ldquo;Anyone with the link&rdquo; so your editor can comment.
            </p>
            <div className="flex justify-end">
                <Button data-autofocus onClick={onClose}>Done</Button>
            </div>
        </div>
    )
}
