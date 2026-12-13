"use client"

import * as React from "react"
import { Check, Copy, FileText, ArrowLeft, ArrowRight } from "lucide-react"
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
    SLIDE_COUNT,
    isGoogleDocUrl,
    localISODate,
    normalizeUrl,
    safeHref,
    validateSlide,
    type AppRow,
    type FormState,
} from "./application-logic"

const ROW_COLUMNS =
    "id, member_id, app_type, title, application_url, deadline, contact_email, notes, doc_source, doc_url, status, editor_id, created_at"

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
    const [step, setStep] = React.useState(0) // 0..5 questions, 6 = result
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

    // Auto-advance on single-choice slides. The timer always runs the latest
    // next(), so it validates exactly like the Next button does.
    const reduced = useReducedMotion()
    const nextRef = React.useRef<() => void>(() => {})
    const advanceTimer = React.useRef<number | null>(null)
    const navKeyDown = React.useRef(false)

    const cancelAdvance = React.useCallback(() => {
        if (advanceTimer.current !== null) {
            window.clearTimeout(advanceTimer.current)
            advanceTimer.current = null
        }
    }, [])

    const formRef = React.useRef(form)
    formRef.current = form

    const onPick = (key: "appType" | "docSource", value: string) => {
        // Arrow/Home/End only move focus inside a radio group; browsers fire a
        // click for them, which must not advance.
        if (navKeyDown.current) return
        if (advanceTimer.current !== null) return // already queued
        advanceTimer.current = window.setTimeout(
            () => {
                advanceTimer.current = null
                // The selection may have changed since the click.
                if (formRef.current[key] !== value) return
                nextRef.current()
            },
            reduced ? 0 : 250
        )
    }

    // A pending advance never survives a slide change or unmount (dialog close).
    React.useEffect(() => cancelAdvance, [step, cancelAdvance])

    const next = () => {
        cancelAdvance()
        const problem = validateSlide(step, form, now, APP_TYPE_VALUES)
        if (problem) {
            setError(problem)
            return
        }
        if (step < SLIDE_COUNT - 1) {
            setStep(step + 1)
            setError(null)
        } else {
            void submit()
        }
    }

    nextRef.current = next

    const back = () => {
        cancelAdvance()
        setError(null)
        setStep((s) => Math.max(0, s - 1))
    }

    async function submit() {
        // Re-check every slide; a back-and-forth edit could have left one invalid.
        for (let i = 0; i < SLIDE_COUNT; i++) {
            const problem = validateSlide(i, form, now, APP_TYPE_VALUES)
            if (problem) {
                setStep(i)
                setError(problem)
                return
            }
        }
        setPhase("saving")
        setStep(SLIDE_COUNT)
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
        }
        const { data, error: insertError } = await supabase
            .from("application_requests")
            .insert(payload as Database["public"]["Tables"]["application_requests"]["Insert"])
            .select(ROW_COLUMNS)
            .single()

        if (insertError || !data) {
            setStep(SLIDE_COUNT - 1)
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
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && step === SLIDE_COUNT - 1) {
            e.preventDefault()
            next()
        }
    }

    const questionStep = step < SLIDE_COUNT
    const titles = [
        "What kind of application?",
        "What is it called?",
        "When is it due?",
        "Where should we email you?",
        "How do you want to share your work?",
        "Anything else for your editor?",
    ]

    return (
        <>
            <DialogHeader>
                {questionStep ? (
                    <>
                        <div className="flex items-center gap-3 pr-10">
                            <p className="font-mono text-xs text-muted-foreground" aria-live="polite">
                                {step + 1} of {SLIDE_COUNT}
                            </p>
                            <div
                                className="flex h-1.5 flex-1 gap-0.5"
                                role="progressbar"
                                aria-valuemin={1}
                                aria-valuemax={SLIDE_COUNT}
                                aria-valuenow={step + 1}
                                aria-label="Progress"
                            >
                                {Array.from({ length: SLIDE_COUNT }).map((_, i) => (
                                    <span
                                        key={i}
                                        className={`flex-1 border border-border motion-safe:transition-colors duration-200 ${
                                            i <= step ? "bg-foreground" : ""
                                        }`}
                                    />
                                ))}
                            </div>
                        </div>
                        <DialogTitle className="mt-2 text-2xl">{titles[step]}</DialogTitle>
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
                        <Slide step={step} form={form} set={set} error={error} now={now} driveEnabled={driveEnabled} onPick={onPick} onSkipPick={cancelAdvance} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                        <Button type="button" variant="ghost" onClick={back} disabled={step === 0}>
                            <ArrowLeft aria-hidden /> Back
                        </Button>
                        <Button type="submit">
                            {step === SLIDE_COUNT - 1 ? "Submit" : "Next"}
                            {step < SLIDE_COUNT - 1 && <ArrowRight aria-hidden />}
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
    step: number
    form: FormState
    set: <K extends keyof FormState>(k: K, v: FormState[K]) => void
    error: string | null
    now: Date
    driveEnabled: boolean
    /** Called when the user actively picks a single-choice tile; the dialog auto-advances. */
    onPick: (key: "appType" | "docSource", value: string) => void
    /** A pick that must not advance: cancels any pending advance. */
    onSkipPick: () => void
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

function Slide({ step, form, set, error, now, driveEnabled, onPick, onSkipPick }: SlideProps) {
    const errId = `slide-error-${step}`
    const invalid = error ? { "aria-invalid": true, "aria-describedby": errId } : {}

    switch (step) {
        case 0:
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
                                onChange={() => set("appType", t.value)}
                                onPick={() => onPick("appType", t.value)}
                            >
                                {t.hint}
                            </Tile>
                        ))}
                    </div>
                    <FieldError id={errId} message={error} />
                </fieldset>
            )
        case 1:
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
        case 2:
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
        case 3:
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
        case 4:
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
                                onPick={() => onPick("docSource", "created")}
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
                            onPick={onSkipPick}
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
        default:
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
