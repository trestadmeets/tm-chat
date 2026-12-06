'use client';
import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAccountGate, useSession } from '@/lib/session';

/** Synkar valt tema och skickar konton som måste byta lösenord eller aktivera MFA rätt. */
export function Gate({ children }: { children: ReactNode }) {
  const s = useSession();
  const gate = useAccountGate();
  const path = usePathname();
  const router = useRouter();
  useEffect(() => { document.documentElement.dataset.theme = s.user.theme; }, [s.user.theme]);
  const onSecurity = path.startsWith('/installningar/sakerhet');
  useEffect(() => { if (gate && !onSecurity) router.replace('/installningar/sakerhet'); }, [gate, onSecurity, router]);
  if (gate && !onSecurity) return null;
  return <>{children}</>;
}
