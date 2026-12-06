// Single source of truth for application types (the Applications tab).
// The same five values are the CHECK allowlist on application_requests.app_type
// and application_editors.app_type in supabase/sql/009_applications.sql, so
// adding a type means editing this list AND those constraints.
//
// Chip styling follows lib/category-colors.tsx ("Cream & Black"): flat
// lowercase monospace, no pills, colours from the theme's secondary palette.

export const APP_TYPE_VALUES = ["internship", "program", "leadership", "college", "other"] as const

export type AppType = (typeof APP_TYPE_VALUES)[number]

const CHIP_BASE =
    "inline-flex items-center font-mono lowercase tracking-tight text-[11px] leading-tight px-1.5 py-px rounded-none whitespace-nowrap"

export const APP_TYPES: { value: AppType; label: string; hint: string; chip: string }[] = [
    {
        value: "internship",
        label: "Internship",
        hint: "Summer or school-year internships",
        chip: `${CHIP_BASE} border border-border text-foreground`,
    },
    {
        value: "program",
        label: "Program",
        hint: "Summer programs, research, fellowships",
        chip: `${CHIP_BASE} border border-border text-foreground`,
    },
    {
        value: "leadership",
        label: "Leadership Role",
        hint: "Club president, board and captain roles",
        chip: `${CHIP_BASE} text-[var(--chart-cat-3)] bg-[color-mix(in_srgb,var(--chart-cat-3)_14%,var(--background))]`,
    },
    {
        value: "college",
        label: "College",
        hint: "Essays, supplements, activity lists",
        chip: `${CHIP_BASE} text-[var(--chart-cat-4)] bg-[color-mix(in_srgb,var(--chart-cat-4)_14%,var(--background))]`,
    },
    {
        value: "other",
        label: "Other",
        hint: "Scholarships and anything else",
        chip: `${CHIP_BASE} border border-dashed border-muted-foreground text-muted-foreground`,
    },
]

const BY_VALUE = new Map<string, (typeof APP_TYPES)[number]>(APP_TYPES.map((t) => [t.value, t]))

export function isAppType(v: string): v is AppType {
    return BY_VALUE.has(v)
}

export function appTypeLabel(v: string): string {
    return BY_VALUE.get(v)?.label ?? v
}

export function appTypeChip(v: string): string {
    return BY_VALUE.get(v)?.chip ?? APP_TYPES[4].chip
}
