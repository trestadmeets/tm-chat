import type { ReactNode } from 'react';

/** Varje sida tonar in när man byter sida. Mallen ritas om vid varje navigering, layouten gör det inte. */
export default function Template({ children }: { children: ReactNode }) {
  return <div className="sida-in flex min-h-0 flex-1 flex-col">{children}</div>;
}
