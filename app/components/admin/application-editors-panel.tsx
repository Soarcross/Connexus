"use client"

import { useCallback, useEffect, useState } from "react"
import { getSupaBrowserClient } from "@/lib/supabase/client"
import { errorMessage } from "@/lib/error-message"
import { Card, CardContent } from "@/app/components/ui/card"
import { Badge } from "@/app/components/ui/badge"
import { Button } from "@/app/components/ui/button"

// Shared by the platform-admin and chapter-admin dashboards. Lists who may
// claim application requests, and grants/revokes each of the five types.
// Reads go through the browser client (application_editors has a SELECT policy
// for platform admins and the chapter's own admins); writes go through the
// service-role set-editor routes, since clients have no write grant.

export const APP_TYPES = [
    { value: "internship", label: "Internship" },
    { value: "program", label: "Program" },
    { value: "leadership", label: "Leadership" },
    { value: "college", label: "College" },
    { value: "other", label: "Other" },
] as const

type AppType = (typeof APP_TYPES)[number]["value"]

type EditorRow = {
    id: string
    profile_id: string
    app_type: string
    chapter_id: string | null
}

export type EditorPerson = { id: string; full_name: string | null }
export type EditorChapter = { id: string; name: string }

type Props = {
    /** API route that applies a grant/revoke. */
    endpoint: "/api/admin/set-editor" | "/api/chapter-admin/set-editor"
    /** People who can be appointed. */
    people: EditorPerson[]
    /**
     * Platform admin: every chapter, so a scope can be picked (plus National).
     * Chapter admin: omit; the scope is fixed to the admin's own chapter.
     */
    chapters?: EditorChapter[]
    /** Chapter admin: the chapter every grant is scoped to. */
    chapterId?: string
}

const NATIONAL = "national"

export function ApplicationEditorsPanel({ endpoint, people, chapters, chapterId }: Props) {
    const [editors, setEditors] = useState<EditorRow[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [personId, setPersonId] = useState("")
    const [scope, setScope] = useState<string>(NATIONAL)
    const [busyKey, setBusyKey] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)

    const isPlatform = chapters !== undefined
    const nameOf = (id: string) => people.find(p => p.id === id)?.full_name ?? "Unnamed"
    const scopeLabel = (chapterId: string | null) =>
        chapterId === null ? "National" : chapters?.find(c => c.id === chapterId)?.name ?? "This chapter"

    const load = useCallback(async () => {
        const supabase = getSupaBrowserClient()
        const { data, error: loadError } = await supabase
            .from("application_editors")
            .select("id, profile_id, app_type, chapter_id")
            .order("created_at", { ascending: true })
        if (loadError) {
            setError("Could not load editors.")
        } else {
            setEditors(data ?? [])
        }
        setLoading(false)
    }, [])

    useEffect(() => {
        void load()
    }, [load])

    // The chapter scope a grant/revoke applies to; null = national.
    const selectedChapterId = isPlatform ? (scope !== NATIONAL ? scope : null) : (chapterId ?? null)

    function hasGrant(profileId: string, appType: AppType, chapterId: string | null) {
        return editors.some(
            e => e.profile_id === profileId && e.app_type === appType && e.chapter_id === chapterId
        )
    }

    async function setGrant(profileId: string, appType: AppType, grant: boolean) {
        const key = `${profileId}:${appType}`
        setBusyKey(key)
        setNotice(null)
        setError(null)
        try {
            const res = await fetch(endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                    isPlatform
                        ? { profileId, appType, grant, chapterId: selectedChapterId }
                        : { profileId, appType, grant }
                ),
            })
            const json = await res.json()
            if (!res.ok) throw new Error(json.error ?? "Failed to update editor access.")
            if (!grant) {
                const released = typeof json.released === "number" ? json.released : 0
                const revoked = typeof json.driveRevoked === "number" ? json.driveRevoked : 0
                const failed = typeof json.driveFailed === "number" ? json.driveFailed : 0
                const lookupFailed = json.driveLookupFailed === true
                const docs = (n: number) => `${n} doc${n === 1 ? "" : "s"}`
                const parts: string[] = []
                if (released > 0) parts.push(`Released ${released} claimed request${released === 1 ? "" : "s"} back to the queue.`)
                if (revoked > 0) parts.push(`Removed their access to ${docs(revoked)}.`)
                if (failed > 0) parts.push(`Couldn't remove access to ${docs(failed)}; remove that access by hand in the Connexus Drive account.`)
                if (lookupFailed) parts.push("Couldn't check which docs they had access to. Remove their access by hand in the Connexus Drive account.")
                if (parts.length > 0) setNotice(parts.join(" "))
            }
            await load()
        } catch (err) {
            setError(errorMessage(err, "Failed to update editor access."))
            // A 500 can follow a revoke that did succeed, so refresh the list anyway.
            void load()
        } finally {
            setBusyKey(null)
        }
    }

    // Current editors, one row per (person, scope) with their types.
    const grouped = new Map<string, { profileId: string; chapterId: string | null; types: AppType[] }>()
    for (const e of editors) {
        const key = `${e.profile_id}:${e.chapter_id ?? NATIONAL}`
        const entry = grouped.get(key) ?? { profileId: e.profile_id, chapterId: e.chapter_id, types: [] }
        entry.types.push(e.app_type as AppType)
        grouped.set(key, entry)
    }

    return (
        <div className="flex flex-col gap-4">
            <div>
                <h3 className="text-lg font-semibold">Application editors</h3>
                <p className="text-sm text-muted-foreground">
                    Editors claim application requests of the types you give them. &quot;Other&quot; requests can be claimed by any editor.
                </p>
            </div>

            {error && <div className="bg-destructive/10 text-destructive text-sm px-4 py-3">{error}</div>}
            {notice && <div role="status" className="border border-border text-sm px-4 py-3">{notice}</div>}

            <div className="flex flex-col gap-2">
                {loading ? (
                    <p className="text-sm text-muted-foreground">Loading editors…</p>
                ) : grouped.size === 0 && error ? null : grouped.size === 0 ? (
                    <Card><CardContent className="py-8 text-center text-muted-foreground text-sm">No editors yet.</CardContent></Card>
                ) : (
                    [...grouped.values()].map(g => (
                        <Card key={`${g.profileId}:${g.chapterId ?? NATIONAL}`}>
                            <CardContent className="py-3 flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold">{nameOf(g.profileId)}</span>
                                <Badge variant="outline">{scopeLabel(g.chapterId)}</Badge>
                                {g.types.map(t => (
                                    <Badge key={t} variant="secondary" className="capitalize">{t}</Badge>
                                ))}
                            </CardContent>
                        </Card>
                    ))
                )}
            </div>

            <Card>
                <CardContent className="py-4 flex flex-col gap-3">
                    <p className="text-sm font-semibold">Appoint or remove an editor</p>
                    <div className="flex flex-col gap-2 sm:flex-row">
                        <select
                            aria-label="Member"
                            className="h-9 w-full border border-border bg-background px-2 text-sm sm:max-w-xs"
                            value={personId}
                            onChange={e => setPersonId(e.target.value)}
                        >
                            <option value="">Choose a member…</option>
                            {people.map(p => (
                                <option key={p.id} value={p.id}>{p.full_name ?? "Unnamed"}</option>
                            ))}
                        </select>
                        {isPlatform && (
                            <select
                                aria-label="Scope"
                                className="h-9 w-full border border-border bg-background px-2 text-sm sm:max-w-xs"
                                value={scope}
                                onChange={e => setScope(e.target.value)}
                            >
                                <option value={NATIONAL}>National (all chapters)</option>
                                {chapters.map(c => (
                                    <option key={c.id} value={c.id}>{c.name}</option>
                                ))}
                            </select>
                        )}
                    </div>
                    {personId && (
                        <div className="flex flex-wrap gap-2">
                            {APP_TYPES.map(t => {
                                const on = hasGrant(personId, t.value, selectedChapterId)
                                const busy = busyKey === `${personId}:${t.value}`
                                return (
                                    <Button
                                        key={t.value}
                                        size="sm"
                                        variant={on ? "default" : "outline"}
                                        aria-pressed={on}
                                        disabled={busy}
                                        onClick={() => setGrant(personId, t.value, !on)}
                                    >
                                        {t.label}
                                    </Button>
                                )
                            })}
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    )
}
