// Server-only. Never import this from a "use client" file: it reads the Drive
// refresh token. (`server-only` is not installed, so this comment is the guard.)
//
// Talks to Google with plain fetch -- no googleapis dependency. The doc is
// created through Drive v3 alone (multipart upload of HTML converted to a
// Google Doc), so the Docs API does not need enabling, and the single
// `drive.file` scope is enough. Docs are owned by the account the refresh
// token was issued for (hsconnexus@gmail.com).
//
// Errors carry a status and a short code only. Tokens, client secrets and
// response bodies are never logged or put in messages.

import { appTypeLabel } from "@/lib/application-types"
import {
    FOCUSES,
    PIECES,
    STAGES,
    essaySlots,
    isCountable,
    parseIntake,
    summarizeIntake,
} from "@/app/components/applications/intake"

export type DriveErrorCode = "not_configured" | "auth_failed" | "request_failed"

export class DriveError extends Error {
    readonly code: DriveErrorCode
    readonly status: number | null

    constructor(code: DriveErrorCode, message: string, status: number | null = null) {
        super(message)
        this.name = "DriveError"
        this.code = code
        this.status = status
    }
}

export type DriveDoc = { fileId: string; url: string }

export function isDriveConfigured(): boolean {
    return Boolean(
        process.env.GOOGLE_CLIENT_ID &&
        process.env.GOOGLE_CLIENT_SECRET &&
        process.env.GOOGLE_DRIVE_REFRESH_TOKEN
    )
}

async function getAccessToken(): Promise<string> {
    const clientId = process.env.GOOGLE_CLIENT_ID
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET
    const refreshToken = process.env.GOOGLE_DRIVE_REFRESH_TOKEN
    if (!clientId || !clientSecret || !refreshToken) {
        throw new DriveError("not_configured", "Google Drive is not configured.")
    }

    const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: refreshToken,
            grant_type: "refresh_token",
        }),
        cache: "no-store",
    })
    if (!res.ok) {
        throw new DriveError("auth_failed", "Google rejected the Drive credentials.", res.status)
    }
    const json = (await res.json()) as { access_token?: unknown }
    if (typeof json.access_token !== "string" || !json.access_token) {
        throw new DriveError("auth_failed", "Google returned no access token.", res.status)
    }
    return json.access_token
}

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
}

/** Escapes text and keeps the member's line breaks. */
function escapeMultiline(s: string): string {
    return escapeHtml(s).split(/\r\n|\r|\n/).join("<br>")
}

export type StarterDocInput = {
    title: string
    intake?: unknown
    appType?: string | null
    deadline?: string | null
    applicationUrl?: string | null
    notes?: string | null
}

const MAX_DOC_SECTIONS = 30

function fallbackSections(): string[] {
    return [
        "<h2>Prompt 1</h2>",
        "<p>Paste the first prompt here.</p>",
        "<h2>Response 1</h2>",
        "<p>Write your response here.</p>",
        "<h2>Prompt 2</h2>",
        "<p>Paste the second prompt here.</p>",
        "<h2>Response 2</h2>",
        "<p>Write your response here.</p>",
    ]
}

// Drive's HTML import keeps inline font styles, and both families are in
// Google Docs' font list, so the doc opens in them instead of Arial.
const DOC_STYLES: Record<string, string> = {
    h1: "font-family:'Playfair Display',serif;font-size:26pt;font-weight:700;color:#1A1712;",
    h2: "font-family:'Playfair Display',serif;font-size:16pt;font-weight:700;color:#1A1712;",
    p: "font-family:Lora,serif;font-size:11.5pt;line-height:1.5;color:#1A1712;",
    li: "font-family:Lora,serif;font-size:11.5pt;line-height:1.5;color:#1A1712;",
}

/** Adds the doc fonts to our own bare tags. User text is escaped, so it holds no tags. */
function applyDocFonts(html: string): string {
    return html.replace(/<(h1|h2|p|li)>/g, (_m, tag: string) => `<${tag} style="${DOC_STYLES[tag]}">`)
}

/** Starter body: title, a summary for the editor, then one section per piece. */
export function buildStarterHtml(input: string | StarterDocInput): string {
    return applyDocFonts(buildStarterBody(input))
}

function buildStarterBody(input: string | StarterDocInput): string {
    const inp: StarterDocInput = typeof input === "string" ? { title: input } : input
    const t = escapeHtml(inp.title)
    const intake = parseIntake(inp.intake)
    const slots = intake ? essaySlots(intake.pieces, intake.counts) : []
    const others = (intake?.pieces ?? []).filter((p) => !isCountable(p))
    if (!intake || (slots.length === 0 && others.length === 0)) {
        return ["<html><body>", `<h1>${t}</h1>`, ...fallbackSections(), "</body></html>"].join("")
    }

    const typeLabel = inp.appType ? appTypeLabel(inp.appType) : null
    const summary: string[] = []
    if (typeLabel) summary.push(`Type: ${escapeHtml(typeLabel)}`)
    summary.push(`Deadline: ${inp.deadline ? escapeHtml(inp.deadline) : "No fixed deadline"}`)
    if (inp.applicationUrl) summary.push(`Link: ${escapeHtml(inp.applicationUrl)}`)
    const included = summarizeIntake({ ...intake, stage: null, focus: [], wordLimit: null })[0]
    if (included) summary.push(`Included: ${escapeHtml(included)}`)
    const stage = STAGES.find((s) => s.value === intake.stage)
    if (stage) summary.push(`Stage: ${escapeHtml(stage.label)}`)
    if (intake.focus.length > 0) {
        summary.push(
            `Focus: ${escapeHtml(intake.focus.map((f) => FOCUSES.find((x) => x.value === f)?.label ?? f).join(", "))}`
        )
    }
    if (intake.wordLimit) summary.push(`Typical word limit: ${intake.wordLimit}`)

    const sections: string[] = []
    for (const slot of slots) {
        const prompt = intake.prompts.find((p) => p.label === slot.label)?.text
        sections.push(
            [
                `<h2>${escapeHtml(slot.label)}</h2>`,
                `<p><b>Prompt</b></p>`,
                `<p>${prompt ? escapeMultiline(prompt) : "Paste the prompt here."}</p>`,
                ...(intake.wordLimit ? [`<p>Word limit: about ${intake.wordLimit} words.</p>`] : []),
                "<p>Write your response here.</p>",
            ].join("")
        )
    }
    // Keep room for the non-essay pieces: essays are trimmed first.
    sections.splice(Math.max(0, MAX_DOC_SECTIONS - others.length))
    for (const p of others) {
        const label = PIECES.find((x) => x.value === p)?.label ?? p
        sections.push(`<h2>${escapeHtml(label)}</h2><p>Paste or draft it here.</p>`)
    }

    return [
        "<html><body>",
        `<h1>${t}</h1>`,
        "<h2>Summary for your editor</h2>",
        `<ul>${summary.map((l) => `<li>${l}</li>`).join("")}</ul>`,
        ...sections.slice(0, MAX_DOC_SECTIONS),
        "</body></html>",
    ].join("")
}

export async function createApplicationDoc(input: string | StarterDocInput): Promise<DriveDoc> {
    const title = typeof input === "string" ? input : input.title
    const token = await getAccessToken()
    const boundary = `connexus-${crypto.randomUUID()}`
    const metadata = {
        name: title.slice(0, 200),
        mimeType: "application/vnd.google-apps.document",
    }
    const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${buildStarterHtml(input)}\r\n` +
        `--${boundary}--`

    const res = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": `multipart/related; boundary=${boundary}`,
            },
            body,
            cache: "no-store",
        }
    )
    if (!res.ok) {
        throw new DriveError("request_failed", "Could not create the Google Doc.", res.status)
    }
    const json = (await res.json()) as { id?: unknown; webViewLink?: unknown }
    if (typeof json.id !== "string" || !json.id) {
        throw new DriveError("request_failed", "Google returned no file id.", res.status)
    }
    const url =
        typeof json.webViewLink === "string" && json.webViewLink
            ? json.webViewLink
            : `https://docs.google.com/document/d/${json.id}/edit`
    return { fileId: json.id, url }
}

/** Best-effort cleanup of a file we created but could not save. */
export async function deleteDoc(fileId: string): Promise<void> {
    const token = await getAccessToken()
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
    })
    if (!res.ok && res.status !== 404) {
        throw new DriveError("request_failed", "Could not delete the Google Doc.", res.status)
    }
}

// Notification emails are off on purpose: with them on, a member could make the
// platform account send Google share emails (member-chosen title) to any
// address. Callers hand the link back in the API response instead.
export async function shareDoc(
    fileId: string,
    email: string,
    role: "writer" | "commenter" | "reader" = "writer"
): Promise<void> {
    const token = await getAccessToken()
    const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ type: "user", role, emailAddress: email }),
            cache: "no-store",
        }
    )
    if (!res.ok) {
        throw new DriveError("request_failed", "Could not share the Google Doc.", res.status)
    }
}

export type DrivePermission = {
    id?: string
    emailAddress?: string
    role?: string
    type?: string
}

/**
 * Which permission ids belong to `email`: user-type, same address ignoring
 * case, and never the owner. Pure so it can be tested without Drive.
 */
export function permissionIdsToRevoke(permissions: DrivePermission[], email: string): string[] {
    const target = email.trim().toLowerCase()
    if (!target) return []
    return permissions
        .filter(
            (p) =>
                typeof p.id === "string" &&
                p.id !== "" &&
                p.type === "user" &&
                p.role !== "owner" &&
                typeof p.emailAddress === "string" &&
                p.emailAddress.trim().toLowerCase() === target
        )
        .map((p) => p.id as string)
}

/** Removes `email`'s access to a doc we own. "not_found" = file gone or no matching permission. */
export async function revokeDocAccess(fileId: string, email: string): Promise<"removed" | "not_found"> {
    const token = await getAccessToken()
    const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`
    const headers = { Authorization: `Bearer ${token}` }

    const list = await fetch(`${base}?fields=${encodeURIComponent("permissions(id,emailAddress,role,type)")}`, {
        headers,
        cache: "no-store",
    })
    if (list.status === 404) return "not_found"
    if (!list.ok) {
        throw new DriveError("request_failed", "Could not list the Google Doc's permissions.", list.status)
    }
    const json = (await list.json()) as { permissions?: DrivePermission[] }
    const ids = permissionIdsToRevoke(Array.isArray(json.permissions) ? json.permissions : [], email)
    if (ids.length === 0) return "not_found"

    for (const id of ids) {
        const res = await fetch(`${base}/${encodeURIComponent(id)}`, {
            method: "DELETE",
            headers,
            cache: "no-store",
        })
        if (!res.ok && res.status !== 404) {
            throw new DriveError("request_failed", "Could not remove access to the Google Doc.", res.status)
        }
    }
    return "removed"
}
