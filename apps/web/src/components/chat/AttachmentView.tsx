'use client';
import { useEffect, useRef, useState } from 'react';
import { Download, FileText, ImageOff, ShieldAlert } from 'lucide-react';
import type { MatrixClient } from 'matrix-js-sdk';
import { attachmentUrl, formatSize, INLINE_IMAGE_TYPES, loadAttachment } from '@/lib/chat/attachments';
import type { Attachment } from '@/lib/chat/timeline';
import { Button, Dialog } from '@/components/ui';

/** Visar en krypterad bilaga: bilder direkt (kan inte laddas ner), andra filer som ett kort med nedladdning. */
export function AttachmentView({ client, a }: { client: MatrixClient; a: Attachment }) {
  if (!a.file) {
    return (
      <p className="flex items-center gap-1.5 text-sm italic text-svag">
        <ShieldAlert size={14} />Bilagan skickades okrypterad och visas inte.
      </p>
    );
  }
  const inline = a.kind === 'bild' && (INLINE_IMAGE_TYPES as readonly string[]).includes(a.mimetype);
  return inline ? <ImageAttachment client={client} a={a} /> : <FileAttachment client={client} a={a} />;
}

function useObjectUrl(client: MatrixClient, a: Attachment) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const fileKey = a.file ? `${a.file.url}|${a.file.hashes?.sha256}` : null;
  const fileRef = useRef(a.file);
  fileRef.current = a.file;
  useEffect(() => {
    const file = fileRef.current;
    if (!file) return;
    let live = true;
    attachmentUrl(client, file, a.mimetype)
      .then((u) => { if (live) setUrl(u); })
      .catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [client, fileKey, a.mimetype]);
  return { url, error };
}

function download(url: string, name: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function ImageAttachment({ client, a }: { client: MatrixClient; a: Attachment }) {
  const { url, error } = useObjectUrl(client, a);
  const [open, setOpen] = useState(false);
  // Platsen reserveras i rätt proportion så att chatten inte hoppar när bilden laddats.
  const ratio = a.w && a.h ? a.w / a.h : 4 / 3;
  const width = Math.min(320, Math.round(240 * ratio));
  if (error) {
    return <p className="flex items-center gap-1.5 text-sm italic text-svag"><ImageOff size={14} />Bilden kunde inte visas.</p>;
  }
  return (
    <>
      <button type="button" onClick={() => url && setOpen(true)} className="mt-1 block max-w-full overflow-hidden rounded-md border border-linje bg-asfalt"
        style={{ width, aspectRatio: `${ratio}` }} aria-label={`Visa bilden ${a.name}`}>
        {url ? <img src={url} alt={a.name} draggable={false} className="pointer-events-none size-full object-cover" data-testid="bilaga-bild" /> : <span className="block size-full animate-pulse bg-upphojd" />}
      </button>
      <Dialog open={open} onOpenChange={setOpen} title={a.name} description={formatSize(a.size)}>
        {url ? (
          <div className="grid gap-3">
            {/* Bilder kan inte laddas ner eller sparas. De visas bara i appen. */}
            <img src={url} alt={a.name} draggable={false} className="pointer-events-none max-h-[65vh] w-full rounded-md object-contain" />
          </div>
        ) : null}
      </Dialog>
    </>
  );
}

function FileAttachment({ client, a }: { client: MatrixClient; a: Attachment }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function save() {
    setBusy(true); setError(false);
    try {
      const blob = await loadAttachment(client, a.file!, a.mimetype);
      const url = URL.createObjectURL(blob);
      download(url, a.name);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { setError(true); } finally { setBusy(false); }
  }
  return (
    <div className="mt-1 flex max-w-sm items-center gap-3 rounded-md border border-linje bg-asfalt px-3 py-2" data-testid="bilaga-fil">
      <FileText size={22} className="shrink-0 text-dampad" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{a.name}</p>
        <p className="text-xs text-svag">{error ? 'Filen kunde inte hämtas' : formatSize(a.size)}</p>
      </div>
      <Button size="sm" onClick={save} busy={busy} aria-label={`Ladda ner ${a.name}`}><Download size={15} /></Button>
    </div>
  );
}
