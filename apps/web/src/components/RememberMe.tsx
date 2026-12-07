'use client';

/** "Kom ihåg mig": inloggningen gäller i 30 dagar och förlängs när appen används. */
export function RememberMe({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-4 accent-[var(--c-natrium)]" />
      <span>
        Kom ihåg mig
        <span className="block text-sm text-dampad">Du förblir inloggad på den här enheten i 30 dagar efter senaste besöket. Kryssa inte i på en enhet som andra använder.</span>
      </span>
    </label>
  );
}
