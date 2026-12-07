'use client';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useRaceLocations, type RaceLocation } from '@/lib/race';
import { Button, Empty, PageHeader } from '@/components/ui';
import { ArchivedRow, History, LocationDialog, ReleaseDialog } from '@/components/race/ReleaseTools';

export default function RaceHubPage() {
  const { data: locations, isLoading } = useRaceLocations();
  const [open, setOpen] = useState<RaceLocation | null>(null);
  const [editing, setEditing] = useState<RaceLocation | 'ny' | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const active = (locations ?? []).filter((l) => !l.archived);
  const archived = (locations ?? []).filter((l) => l.archived);

  return (
    <>
      <PageHeader
        title="Race hub"
        description="Välj en plats för att släppa den. Förarna får den alltid först, i Förarlista. Publiken får den i Kvällslista och Säsongslista, direkt eller efter några minuter, och ser en nedräkning så länge. En ny plats ersätter den förra. Platser till en tävling släpper du från tävlingen under Tävlingar."
        actions={<Button variant="sekundar" onClick={() => setEditing('ny')}><Plus size={16} />Ny plats</Button>}
      />

      {isLoading ? <p className="text-dampad">Laddar …</p> : null}
      {!isLoading && active.length === 0 ? <Empty>Inga platser än. Lägg in de platser ni brukar köra på, så släpper ni dem med ett klick.</Empty> : null}

      <ul className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3" aria-label="Platser">
        {active.map((l) => (
          <li key={l.id}>
            <button onClick={() => setOpen(l)}
              className="group flex h-full w-full flex-col items-start rounded-lg border border-linje bg-panel px-4 py-4 text-left transition-colors hover:border-natrium focus-visible:border-natrium">
              <span className="rubrik text-[1.45rem] leading-tight group-hover:text-natrium">{l.name}</span>
              <span className="mt-1.5 line-clamp-2 text-sm text-dampad">{l.address}</span>
            </button>
          </li>
        ))}
      </ul>

      {archived.length ? (
        <div className="mt-4">
          <Button size="sm" variant="spok" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
            {showArchived ? 'Dölj arkiverade' : `Arkiverade platser (${archived.length})`}
          </Button>
          {showArchived ? (
            <ul className="mt-2 divide-y divide-linje rounded-lg border border-linje">
              {archived.map((l) => <ArchivedRow key={l.id} l={l} />)}
            </ul>
          ) : null}
        </div>
      ) : null}

      <History />

      {open ? <ReleaseDialog key={open.id} location={open} onClose={() => setOpen(null)} onEdit={() => { setEditing(open); setOpen(null); }} /> : null}
      {editing ? <LocationDialog key={editing === 'ny' ? 'ny' : editing.id} location={editing === 'ny' ? undefined : editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

