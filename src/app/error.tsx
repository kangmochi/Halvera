"use client";

import Link from "next/link";

export default function GlobalError({
  reset,
}: {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#09090b] px-5 py-16 text-white/80">
      <div className="glass glass-edge max-w-md space-y-5 p-8 text-center">
        <div className="font-mono text-[10.5px] uppercase tracking-[0.22em] text-white/45">
          Halvera Runtime Boundary
        </div>
        <h1 className="font-display text-3xl text-white">
          Something interrupted the terminal.
        </h1>
        <p className="text-sm leading-relaxed text-white/55">
          No transaction was signed or broadcast. You can retry the current view or return to the Halvera homepage.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="btn-solid !px-5 !py-2.5 !text-xs"
          >
            Try again
          </button>
          <Link href="/" className="btn-ghost !px-5 !py-2.5 !text-xs">
            Return home
          </Link>
        </div>
      </div>
    </main>
  );
}
