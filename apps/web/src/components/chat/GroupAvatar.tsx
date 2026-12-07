'use client';
import { Users } from 'lucide-react';
import { GROUP_COLORS } from '@tm/shared';

export type GroupColor = (typeof GROUP_COLORS)[number];

/** Färgerna följer temat där det finns en token; blå och lila är egna, dämpade toner. */
export const GROUP_COLOR_VALUE: Record<GroupColor, string> = {
  natrium: 'var(--c-natrium)', brom: 'var(--c-brom)', gront: 'var(--c-gront)', bla: '#5b8fd9', lila: '#9a7fd6', gra: 'var(--c-dampad)',
};
export const GROUP_COLOR_LABEL: Record<GroupColor, string> = {
  natrium: 'Gul', brom: 'Röd', gront: 'Grön', bla: 'Blå', lila: 'Lila', gra: 'Grå',
};

/** Gruppbild: en symbol på en färgad platta. Utan vald symbol visas en neutral gruppikon. */
export function GroupAvatar({ emoji, color, size = 20 }: { emoji: string | null; color: string | null; size?: number }) {
  const c = GROUP_COLOR_VALUE[(color ?? 'gra') as GroupColor] ?? GROUP_COLOR_VALUE.gra;
  return (
    <span
      aria-hidden
      className="inline-grid shrink-0 place-items-center rounded-[28%] border"
      style={{ width: size, height: size, background: `color-mix(in srgb, ${c} 22%, transparent)`, borderColor: `color-mix(in srgb, ${c} 45%, transparent)`, fontSize: size * 0.58, lineHeight: 1 }}
    >
      {emoji ?? <Users size={Math.round(size * 0.6)} style={{ color: c }} />}
    </span>
  );
}
