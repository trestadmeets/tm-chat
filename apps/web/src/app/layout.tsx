import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Trestad Meets', template: '%s – Trestad Meets' },
  description: 'Intern kommunikation för Trestad Meets',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg' },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { themeColor: '#141517', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Läser nonce-huvudet så att sidan renderas dynamiskt och Next sätter nonce på sina skript.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="sv" data-theme="mork" suppressHydrationWarning>
      <body className="min-h-dvh">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
