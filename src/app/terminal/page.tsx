import { Suspense } from "react";
import { TerminalWorkspace } from "@/components/terminal/TerminalWorkspace";

export default function TerminalPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#09090b] font-mono text-xs tracking-[0.2em] text-white/45">
          LOADING HALVERA TERMINAL…
        </div>
      }
    >
      <TerminalWorkspace />
    </Suspense>
  );
}
