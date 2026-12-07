'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CodeText } from '@/components/CodeText';
import QRCode from 'qrcode';
import { LogOut } from 'lucide-react';
import { api } from '@/lib/api';
import { SESSION_KEY, useSession } from '@/lib/session';
import { AuthShell } from '@/components/AuthShell';
import { Button } from '@/components/ui';

/**
 * Det enda en person som inte är fysiskt verifierad ser. Servern lämnar inte ut kanaler,
 * samtal eller chatt till den som inte är verifierad, så det finns inget annat att visa.
 * QR-koden identifierar bara personen för administratören – den ansöker inte om något.
 */
export function AwaitingVerification() {
  const s = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const { data, error } = useQuery({
    queryKey: ['id-kod'],
    queryFn: () => api<{ code: string; expiresAt: string }>('/me/id-code'),
    // Koden gäller i fem minuter; hämta en ny i god tid.
    refetchInterval: 4 * 60_000,
    refetchOnWindowFocus: true,
  });
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return;
    void QRCode.toDataURL(data.code, { margin: 2, width: 512, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }).then(setQr);
  }, [data]);

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    qc.setQueryData(SESSION_KEY, null);
    qc.clear();
    router.replace('/logga-in');
  }

  const revoked = s.verification === 'aterkallad';
  const rejected = s.verification === 'avslagen';
  return (
    <AuthShell
      title={revoked ? 'Din verifiering är återkallad' : rejected ? 'Du är inte verifierad' : 'Väntar på verifiering'}
      lead="Kontakta en administratör för verifiering på plats. Tills dess finns inget att se här."
    >
      <div className="grid gap-5">
        <p className="text-dampad">
          Visa koden för administratören. Hen skannar den och kontrollerar att det är du. Därefter får du tillgång, och
          administratören ger dig de roller du ska ha.
        </p>
        <figure className="grid justify-items-center gap-3 rounded-lg border border-linje bg-panel p-5">
          <div className="grid size-56 place-items-center rounded-md bg-white p-2">
            {qr ? <img src={qr} alt="Din personliga QR-kod för verifiering" className="size-full" data-testid="id-qr" data-code={data?.code} />
              : error ? <span className="px-4 text-center text-sm text-black">Koden kunde inte hämtas. Ladda om sidan.</span>
              : <span className="text-sm text-black/60">Hämtar kod …</span>}
          </div>
          <figcaption className="text-center">
            <span className="block font-semibold">{s.user.displayName}</span>
            <span className="block text-sm text-dampad">@{s.user.username}</span>
            <span className="mt-1 block text-xs text-svag">Koden byts automatiskt var femte minut.</span>
          </figcaption>
          <CodeText code={data?.code} />
        </figure>
        <Button variant="spok" onClick={logout}><LogOut size={16} />Logga ut</Button>
      </div>
    </AuthShell>
  );
}
