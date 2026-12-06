'use client';
import { useEffect, useState } from 'react';

/**
 * Sant först när React har tagit över sidan. Formulär med lösenord är låsta innan dess,
 * så att ett tidigt klick aldrig skickas som ett vanligt formulär (som kan lägga
 * lösenordet i adressfältet).
 */
export function useHydrated() {
  const [h, setH] = useState(false);
  useEffect(() => setH(true), []);
  return h;
}
