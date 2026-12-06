"use client"

import * as React from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/app/components/ui/avatar"
import { Button } from "@/app/components/ui/button"
import { Skeleton } from "@/app/components/ui/skeleton"
import { getSupaBrowserClient } from "@/lib/supabase/client"
import { APP_TYPES } from "@/lib/application-types"
import { formatHours, initials, monthStartNewYork, safeHref } from "./application-logic"
import { TypeChip } from "./parts"

type Range = "all" | "month"

type Stats = {
    total: number
    open: number
    claimed: number
    done: number
    doneSince: number
    avgClaim: number | null
    avgDone: number | null
}
type TypeCount = { app_type: string; done_count: number; open_count: number }
type Leader = {
    editor_id: string
    full_name: string | null
    avatar_url: string | null
    done_count: number
    claimed_count: number
}

function RangeToggle({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
    return (
        <div className="inline-flex border border-border" role="group" aria-label="Time range">
            {(
                [
                    ["all", "All time"],
                    ["month", "This month"],
                ] as const
            ).map(([v, label]) => (
                <button
                    key={v}
                    type="button"
                    aria-pressed={value === v}
                    onClick={() => onChange(v)}
                    className={`px-3 py-1 text-xs ${value === v ? "bg-foreground text-background" : "hover:bg-muted"}`}
                >
                    {label}
                </button>
            ))}
        </div>
    )
}

/** Args for the stats RPCs: omit p_since entirely for all-time. */
function sinceArgs(range: Range): { p_since?: string } {
    return range === "month" ? { p_since: monthStartNewYork() } : {}
}

function ErrorBox({ onRetry }: { onRetry: () => void }) {
    return (
        <div className="flex items-center gap-3 border border-destructive p-4 text-sm text-destructive" role="alert">
            Could not load this.
            <Button variant="outline" size="sm" onClick={onRetry}>
                Try again
            </Button>
        </div>
    )
}

function StaleNote({ onRetry }: { onRetry: () => void }) {
    return (
        <p role="status" className="flex flex-wrap items-center gap-2 border border-border p-2 text-xs text-muted-foreground">
            Couldn&apos;t refresh. Showing earlier numbers.
            <button type="button" onClick={onRetry} className="text-accent underline underline-offset-2">
                Retry
            </button>
        </p>
    )
}

/** Calls `tick` on window focus and every 60 s while the tab is visible (same cadence as the queue). */
function useAutoRefresh(tick: () => void) {
    const ref = React.useRef(tick)
    React.useEffect(() => {
        ref.current = tick
    })
    React.useEffect(() => {
        const run = () => {
            if (document.visibilityState === "visible") ref.current()
        }
        const id = window.setInterval(run, 60_000)
        window.addEventListener("focus", run)
        document.addEventListener("visibilitychange", run)
        return () => {
            window.clearInterval(id)
            window.removeEventListener("focus", run)
            document.removeEventListener("visibilitychange", run)
        }
    }, [])
}

type Loaded<T> = { state: "loading" } | { state: "error" } | { state: "ready"; data: T }

// ---------------------------------------------------------------------------

export function StatsTab({ refreshKey }: { refreshKey: number }) {
    const [range, setRange] = React.useState<Range>("all")
    const [attempt, setAttempt] = React.useState(0)
    useAutoRefresh(() => setAttempt((a) => a + 1))
    const [res, setRes] = React.useState<Loaded<{ stats: Stats; types: TypeCount[] }>>({ state: "loading" })
    const [stale, setStale] = React.useState(false)

    React.useEffect(() => {
        let cancelled = false
        void (async () => {
            const supabase = getSupaBrowserClient()
            const args = sinceArgs(range)
            const [s, t] = await Promise.all([
                supabase.rpc("application_stats", args),
                supabase.rpc("application_stats_by_type", args),
            ])
            if (cancelled) return
            const row = s.data?.[0]
            if (s.error || t.error || !row) {
                setRes((prev) => (prev.state === "ready" ? prev : { state: "error" }))
                setStale(true)
                return
            }
            setStale(false)
            setRes({
                state: "ready",
                data: {
                    stats: {
                        total: row.total_requests ?? 0,
                        open: row.open_count ?? 0,
                        claimed: row.claimed_count ?? 0,
                        done: row.done_count ?? 0,
                        doneSince: row.done_since ?? 0,
                        avgClaim: row.avg_hours_to_claim ?? null,
                        avgDone: row.avg_hours_to_done ?? null,
                    },
                    types: t.data ?? [],
                },
            })
        })()
        return () => {
            cancelled = true
        }
    }, [range, attempt, refreshKey])

    const changeRange = (r: Range) => {
        setRes({ state: "loading" })
        setRange(r)
    }

    return (
        <div className="flex flex-col gap-6">
            <RangeToggle value={range} onChange={changeRange} />
            {res.state === "loading" && <StatsSkeleton />}
            {res.state === "error" && (
                <ErrorBox
                    onRetry={() => {
                        setRes({ state: "loading" })
                        setAttempt((a) => a + 1)
                    }}
                />
            )}
            {res.state === "ready" && stale && <StaleNote onRetry={() => setAttempt((a) => a + 1)} />}
            {res.state === "ready" && <StatsBody range={range} stats={res.data.stats} types={res.data.types} />}
        </div>
    )
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
    return (
        <div className="flex flex-col gap-1 border border-border p-4">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</span>
            <span className="font-serif text-3xl font-semibold leading-none">{value}</span>
            {note && <span className="text-xs text-muted-foreground">{note}</span>}
        </div>
    )
}

function StatsSkeleton() {
    return (
        <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading stats">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="flex flex-col gap-2 border border-border p-4">
                        <Skeleton className="h-3 w-20" />
                        <Skeleton className="h-8 w-16" />
                    </div>
                ))}
            </div>
            <div className="flex flex-col gap-2">
                {Array.from({ length: 5 }).map((_, i) => (
                    <Skeleton key={i} className="h-6 w-full" />
                ))}
            </div>
        </div>
    )
}

function StatsBody({ range, stats, types }: { range: Range; stats: Stats; types: TypeCount[] }) {
    const byType = new Map(types.map((t) => [t.app_type, t]))
    const rows = APP_TYPES.map((t) => ({ value: t.value, done: byType.get(t.value)?.done_count ?? 0 }))
    const max = Math.max(1, ...rows.map((r) => r.done))

    return (
        <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                <Tile label="Total requests" value={String(stats.total)} note="all time" />
                <Tile
                    label="Done"
                    value={String(range === "month" ? stats.doneSince : stats.done)}
                    note={range === "month" ? "this month" : "all time"}
                />
                <Tile label="In progress" value={String(stats.claimed)} note="now" />
                <Tile label="Open" value={String(stats.open)} note="now" />
                <Tile label="Avg time to claim" value={formatHours(stats.avgClaim)} note="all time" />
                <Tile label="Avg time to done" value={formatHours(stats.avgDone)} note="all time" />
            </div>

            <section aria-labelledby="done-by-type" className="flex flex-col gap-3">
                <h3 id="done-by-type" className="text-base">
                    Done by type{range === "month" ? " (this month)" : ""}
                </h3>
                <ul className="flex flex-col gap-2">
                    {rows.map((r) => (
                        <li key={r.value} className="grid grid-cols-[8.5rem_1fr_2rem] items-center gap-3 text-sm">
                            <span>
                                <TypeChip type={r.value} />
                            </span>
                            <span className="h-4 border border-border" aria-hidden>
                                <span
                                    className="block h-full bg-foreground"
                                    style={{ width: `${(r.done / max) * 100}%` }}
                                />
                            </span>
                            <span className="text-right font-mono tabular-nums">{r.done}</span>
                        </li>
                    ))}
                </ul>
            </section>
        </>
    )
}

// ---------------------------------------------------------------------------

export function LeaderboardTab({ userId, refreshKey }: { userId: string; refreshKey: number }) {
    const [range, setRange] = React.useState<Range>("all")
    const [attempt, setAttempt] = React.useState(0)
    useAutoRefresh(() => setAttempt((a) => a + 1))
    const [res, setRes] = React.useState<Loaded<Leader[]>>({ state: "loading" })
    const [stale, setStale] = React.useState(false)

    React.useEffect(() => {
        let cancelled = false
        void (async () => {
            const { data, error } = await getSupaBrowserClient().rpc("editor_leaderboard", {
                ...sinceArgs(range),
                p_limit: 20,
            })
            if (cancelled) return
            if (error || !data) {
                setRes((prev) => (prev.state === "ready" ? prev : { state: "error" }))
                setStale(true)
                return
            }
            setStale(false)
            setRes({ state: "ready", data })
        })()
        return () => {
            cancelled = true
        }
    }, [range, attempt, refreshKey])

    return (
        <div className="flex flex-col gap-4">
            <RangeToggle
                value={range}
                onChange={(r) => {
                    setRes({ state: "loading" })
                    setRange(r)
                }}
            />
            {res.state === "loading" && (
                <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading leaderboard">
                    {Array.from({ length: 5 }).map((_, i) => (
                        <Skeleton key={i} className="h-14 w-full" />
                    ))}
                </div>
            )}
            {res.state === "error" && (
                <ErrorBox
                    onRetry={() => {
                        setRes({ state: "loading" })
                        setAttempt((a) => a + 1)
                    }}
                />
            )}
            {res.state === "ready" && stale && <StaleNote onRetry={() => setAttempt((a) => a + 1)} />}
            {res.state === "ready" &&
                (res.data.length === 0 ? (
                    <p className="border border-dashed border-border p-6 text-sm text-muted-foreground">
                        No finished reviews yet.
                    </p>
                ) : (
                    <ol className="flex flex-col border border-border">
                        {res.data.map((l, i) => {
                            const me = l.editor_id === userId
                            const top = i < 3
                            return (
                                <li
                                    key={l.editor_id}
                                    aria-current={me ? "true" : undefined}
                                    className={`flex items-center gap-3 border-b border-border px-3 py-2.5 last:border-b-0 ${
                                        top ? "border-l-4 border-l-accent" : ""
                                    } ${me ? "bg-muted" : ""}`}
                                >
                                    <span
                                        className={`w-7 shrink-0 text-center font-serif text-xl ${
                                            top ? "font-bold text-accent" : "text-muted-foreground"
                                        }`}
                                    >
                                        {i + 1}
                                    </span>
                                    <Avatar className="size-8 rounded-none">
                                        {safeHref(l.avatar_url) ? <AvatarImage src={safeHref(l.avatar_url) ?? undefined} alt="" /> : null}
                                        <AvatarFallback className="rounded-none text-xs">
                                            {initials(l.full_name)}
                                        </AvatarFallback>
                                    </Avatar>
                                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                                        {l.full_name ?? "Editor"}
                                        {me && <span className="ml-2 text-xs text-muted-foreground">(you)</span>}
                                    </span>
                                    <span className="text-right">
                                        <span className="block font-serif text-2xl font-semibold leading-none">
                                            {l.done_count}
                                        </span>
                                        <span className="text-[11px] text-muted-foreground">done</span>
                                    </span>
                                    <span className="w-16 text-right text-xs text-muted-foreground">
                                        {l.claimed_count} claimed
                                    </span>
                                </li>
                            )
                        })}
                    </ol>
                ))}
        </div>
    )
}
