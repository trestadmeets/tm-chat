import type { ReactNode } from 'react';

/** Ram för inloggning och registrering: ett fokuserat kort på asfalten, under en ensam gatlykta. */
export function AuthShell({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden px-4 py-10">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 h-[28rem] w-[28rem] -translate-x-1/2 rounded-full opacity-[0.13] blur-3xl"
        style={{ background: 'radial-gradient(circle, var(--c-natrium) 0%, transparent 65%)' }}
      />
      <div className="relative w-full max-w-[24rem]">
        <div className="mb-8 flex items-center gap-3">
          <img src="/mark.png" alt="" className="size-10 rounded-lg bg-black p-1" />
          <span className="rubrik text-lg">Trestad Meets</span>
        </div>
        <h1 className="rubrik text-[1.75rem] leading-tight">{title}</h1>
        <p className="mb-7 mt-2 text-dampad">{lead}</p>
        {children}
      </div>
    </main>
  );
}
