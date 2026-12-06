import { Skeleton } from "@/app/components/ui/skeleton"

export default function Loading() {
    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                    <h1 className="text-2xl font-semibold tracking-tight">Applications</h1>
                    <p className="max-w-prose text-sm text-muted-foreground">
                        Get a volunteer editor to look over something you are applying to. Status updates here as
                        editors pick things up.
                    </p>
                </div>
                <Skeleton className="h-9 w-44 shrink-0" />
            </div>

            <div className="flex flex-wrap items-end gap-1 border-b border-border" aria-hidden>
                <Skeleton className="h-9 w-44" />
                <Skeleton className="h-9 w-24" />
            </div>

            <section className="flex flex-col gap-3" aria-busy="true" aria-label="Loading your applications">
                <h2 className="text-xl font-semibold tracking-tight">My applications</h2>
                {[3, 2].map((count, g) => (
                    <div key={g} className="flex flex-col">
                        <div className="flex items-baseline justify-between border-b border-border pb-1">
                            <Skeleton className="h-5 w-24" />
                            <Skeleton className="h-3 w-4" />
                        </div>
                        {Array.from({ length: count }).map((_, i) => (
                            <div
                                key={i}
                                className="grid grid-cols-[64px_1fr] items-center gap-3 border-b border-muted py-3 md:grid-cols-[84px_1fr_auto_auto] md:gap-4"
                            >
                                <div className="flex flex-col gap-1.5">
                                    <Skeleton className="h-4 w-12" />
                                    <Skeleton className="h-3 w-14" />
                                </div>
                                <Skeleton className="h-4 w-2/3" />
                                <Skeleton className="hidden h-5 w-24 md:block" />
                                <Skeleton className="hidden h-8 w-24 md:block" />
                            </div>
                        ))}
                    </div>
                ))}
            </section>
        </div>
    )
}
