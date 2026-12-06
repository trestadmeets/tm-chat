'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ScanLine } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, Dialog } from '@/components/ui';
import { QrScanner } from '@/components/QrScanner';

interface Scanned { id: string; username: string; displayName: string; verification: string }

/**
 * Skannar personens QR-kod med kameran (eller tar emot koden inklistrad) och öppnar personens sida.
 * Skanningen verifierar ingen – administratören kontrollerar personen och verifierar där.
 */
export function ScanIdCodeButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primar" onClick={() => setOpen(true)}><ScanLine size={16} />Skanna QR-kod</Button>
      <Dialog open={open} onOpenChange={setOpen} title="Skanna QR-kod" description="Be personen visa sin kod i appen. Kontrollera sedan att det är rätt person innan du verifierar.">
        {open ? <Scanner /> : null}
      </Dialog>
    </>
  );
}

function Scanner() {
  const router = useRouter();
  return (
    <QrScanner
      onCode={async (code) => {
        const { user } = await api<{ user: Scanned }>('/admin/verifications/scan', { method: 'POST', body: { code } });
        router.push(`/admin/anvandare/${user.id}`);
      }}
    />
  );
}
