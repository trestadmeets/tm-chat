'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useCan } from '@/lib/session';
import { Empty } from '@/components/ui';
import { ListShell } from '@/components/lists/parts';

/** Skickar vidare till den första listan personen får se. */
export default function ListsPage() {
  const can = useCan();
  const router = useRouter();
  const target = can('evening.view') ? '/listor/kvallar' : can('season.view') ? '/listor/sasonger'
    : can('driver.registry.view') || can('driver.self.view') ? '/listor/forare' : null;
  useEffect(() => { if (target) router.replace(target); }, [target, router]);
  if (target) return null;
  return <ListShell><Empty>Du har inte tillgång till någon lista. En administratör ger tillgång efter verifiering.</Empty></ListShell>;
}
