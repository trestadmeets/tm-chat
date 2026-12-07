'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { startPwa } from '@/lib/pwa';
import { setNonce } from 'get-nonce';
import { ApiError } from '@/lib/api';

export function Providers({ children, nonce }: { children: ReactNode; nonce?: string }) {
  // Radix-dialoger lägger in en <style>-tagg; med noncen godkänns den av sidans CSP.
  if (nonce) setNonce(nonce);
  const [qc] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
        refetchOnWindowFocus: true,
      },
    },
  }));
  // Service workern (pushnotiser) och appläget.
  useEffect(() => { startPwa(); }, []);
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}
