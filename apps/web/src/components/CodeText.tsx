'use client';
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui';

/**
 * QR-koden som text, för när kameran inte fungerar: koden kopieras och klistras in i skannern
 * ("Eller klistra in koden"). Den innehåller samma sak som QR-koden och inget mer.
 */
export function CodeText({ code }: { code: string | null | undefined }) {
  const [copied, setCopied] = useState(false);
  if (!code) return null;
  return (
    <details className="w-full text-sm">
      <summary className="cursor-pointer text-center text-dampad hover:text-text">Visa koden som text</summary>
      <div className="mt-2 grid gap-2">
        <code className="tillat-markering block select-all break-all rounded-md border border-linje bg-asfalt px-2.5 py-2 font-mono text-xs" data-testid="kod-text">{code}</code>
        <p className="text-xs text-svag">Om kameran inte fungerar: kopiera koden och klistra in den i skannern.</p>
        <div>
          <Button size="sm" variant="spok" onClick={() => void navigator.clipboard.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })}>
            {copied ? <><Check size={15} />Kopierad</> : <><Copy size={15} />Kopiera</>}
          </Button>
        </div>
      </div>
    </details>
  );
}
