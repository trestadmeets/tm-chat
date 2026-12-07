'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useCan } from '@/lib/session';
import { Button, Dialog, Empty, ErrorBox, PageHeader, cx } from '@/components/ui';
import { CompetitionForm } from '@/components/admin/CompetitionForm';
import { PaymentScannerButton } from '@/components/admin/PaymentScanner';
import { FORMAT_LABEL, STATUS_LABEL, competitionsKey, kr, useCompetitions } from '@/lib/competitions';

export default function AdminCompetitionsPage() {
  const can = useCan();
  const { data, error } = useCompetitions();
  const [open, setOpen] = useState(false);
  const list = data?.competitions ?? [];
  return (
    <>
      <PageHeader title="Tävlingar" description="Öppna event med buy-in, följ prispotten och ta betalt på plats."
        actions={<>
          {can('competition.payments') ? <PaymentScannerButton /> : null}
          {can('competition.manage') ? <Button onClick={() => setOpen(true)}><Plus size={17} />Nytt event</Button> : null}
        </>} />
      <ErrorBox error={error} />
      {data && list.length === 0 ? <Empty>Inga tävlingar ännu.</Empty> : null}
      {list.length > 0 ? (
        <ul className="divide-y divide-linje rounded-lg border border-linje">
          {list.map((c) => (
            <li key={c.id}>
              <Link href={`/admin/tavlingar/${c.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-upphojd/40">
                <span className={cx('w-32 text-sm font-medium', c.status === 'oppen' ? 'text-gront' : 'text-svag')}>{STATUS_LABEL[c.status]}</span>
                <span className="min-w-[12rem] flex-1">
                  <span className="block font-medium">{c.name}</span>
                  <span className="block text-sm text-dampad">
                    {FORMAT_LABEL[c.format]}, buy-in {kr(c.buyInOre)}, avgift {c.serviceFeePercent} %, {c.stats.paid} betalda{c.stats.reserved ? `, ${c.stats.reserved} reserverade` : ''}
                  </span>
                </span>
                <span className="rubrik text-lg text-natrium tabular-nums">{kr(c.stats.potOre)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {open ? <CreateCompetition onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function CreateCompetition({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title="Nytt event" description="Förare kan anmäla sig direkt när eventet är skapat.">
      <CompetitionForm submitLabel="Öppna eventet" onSubmit={async (v) => {
        const { id } = await api<{ id: string }>('/competitions', { method: 'POST', body: v });
        await qc.invalidateQueries({ queryKey: competitionsKey });
        router.push(`/admin/tavlingar/${id}`);
      }} />
    </Dialog>
  );
}
