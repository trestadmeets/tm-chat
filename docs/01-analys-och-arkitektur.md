# Fas 1 – Analys och rekommenderad arkitektur

## 1. Analys av befintligt projekt

| Kontroll | Resultat |
|---|---|
| Befintlig kod i arbetsmappen | Ingen. Mappen var tom. |
| Kopplat GitHub-repo för Trestad Meets | Inget hittat. |
| Tillgängliga verktyg i miljön | Node 22, pnpm, PostgreSQL 16, Docker |

**Slutsats:** Projektet byggs från grunden. Det finns ingen befintlig kod att ta hänsyn till, inga gamla beroenden och inget ansökningssystem att ta bort. Kravet att "ta bort tidigare ansökningsfunktioner" uppfylls genom att sådana funktioner aldrig byggs. Ett automatiskt test (se `03-behorighetsmodell.md`) säkerställer att de aldrig dyker upp.

## 2. Det viktigaste arkitekturbeslutet: hur E2EE ska byggas

Kravet på riktig end-to-end-kryptering styr hela arkitekturen. Tre etablerade alternativ har utvärderats:

| Alternativ | Fördelar | Nackdelar | Bedömning |
|---|---|---|---|
| **Matrix (Olm/Megolm via vodozemac)** | Granskat (Least Authority, 2022). Färdigt webbstöd via `matrix-sdk-crypto-wasm`. Inbyggt stöd för gruppkryptering, enhetsverifiering, korssignering, krypterad nyckelbackup, återkallning av enheter, nyckelrotation, redigering, reaktioner, svar, fästa meddelanden, "skriver…" och olästa meddelanden. | Kräver en Matrix-server (Synapse) bredvid vår egen backend. Synapse är AGPL-licensierad (inga problem vid intern drift utan ändringar). | **Rekommenderas** |
| Signal Protocol (libsignal) | Mycket starkt protokoll | Det finns inget underhållet officiellt bibliotek för webbläsare. TypeScript-paketet fungerar bara i Node/Electron. Gruppchattar och flera enheter måste byggas själv, vilket är riskabelt. | Avråds |
| MLS (RFC 9420) | Modern standard, effektiv för stora grupper | Webbiblioteken är unga och ogranskade. Leverans, enhetshantering och backup måste byggas själv. | Följ utvecklingen, inte nu |

**Rekommendation:** Matrix används som **krypterat meddelandelager**. Trestad Meets egen backend är **den enda källan till sanning** för användare, roller, verifiering, listor och administration. Backend styr Matrix: den skapar rum, hanterar medlemskap och sätter rättigheter. Inget eget krypteringsprotokoll uppfinns.

## 3. Rekommenderad teknisk arkitektur

```
                 ┌────────────────────────── Webbläsare / PWA ─────────────────────────┐
                 │  Next.js (React, TypeScript, Tailwind, Radix/shadcn-komponenter)     │
                 │  matrix-js-sdk + matrix-sdk-crypto-wasm  ← all kryptering sker här   │
                 │  Lokal krypterad sökindex (IndexedDB) för meddelandeinnehåll         │
                 └──────────────┬──────────────────────────────────┬───────────────────┘
                                │ HTTPS + WebSocket                │ HTTPS (Matrix C-S API)
                     ┌──────────▼──────────┐              ┌────────▼─────────┐
                     │  Caddy (TLS, CSP,   │──────────────│  Synapse         │
                     │  säkerhetshuvuden)  │              │  (federation AV, │
                     └──────────┬──────────┘              │  registrering AV)│
                                │                         └────────┬─────────┘
                     ┌──────────▼──────────────┐  Admin-API /      │
                     │  Trestad API (Fastify,  │  Application      │
                     │  TypeScript)            │──Service─────────►│
                     │  • Auth & sessioner     │                   │
                     │  • RBAC & verifiering   │          ┌────────▼─────────┐
                     │  • Listor & förarreg.   │          │ PostgreSQL       │
                     │  • Admin & revisionslogg│          │ (Synapse-databas)│
                     │  • WebSocket för        │          └──────────────────┘
                     │    app-händelser        │
                     └───┬─────────────────┬───┘
                ┌────────▼───────┐  ┌──────▼──────┐
                │ PostgreSQL     │  │ Redis       │
                │ (Trestad-data) │  │ rate limit, │
                └────────────────┘  │ pub/sub,    │
                                    │ cache       │
                                    └─────────────┘
```

### Komponentval

| Del | Val | Motivering |
|---|---|---|
| Monorepo | pnpm workspaces | Delade typer och valideringsscheman mellan frontend och backend |
| Frontend | Next.js 16 (App Router), TypeScript strict | Krav i specifikationen, bra PWA-stöd |
| UI | Tailwind CSS + Radix UI (via shadcn/ui), lucide-ikoner | Tillgängliga, opolerade grundkomponenter som stylas till eget mörkt tema |
| Klientdata | TanStack Query + Zustand | Server-cache respektive lokalt UI-tillstånd |
| Backend | Fastify + TypeScript, separat från Next.js | Tydlig säkerhetsgräns, inbyggt WebSocket-stöd, snabb, schemavalidering |
| Validering | Zod, delade scheman i `packages/shared` | Samma regler i klient och server, men servern är alltid den som avgör |
| Databas | PostgreSQL 16 + postgres.js, migreringar i ren SQL | Alla frågor är parametriserade via taggade mallar (skydd mot SQL-injektion). Säkerhetsregler ligger som triggers och constraints i SQL-migreringarna. *(Ändrat från Drizzle i fas 2: reglerna är lättare att granska i ren SQL.)* |
| Cache/realtid | Redis | Rate limiting, pub/sub för WebSocket-händelser, behörighetscache med versionsnummer |
| Chattransport | Synapse (Matrix-hemserver), privat utan federation | Granskad E2EE, enheter, backup, rum och relationer |
| Inloggning i Matrix | Synapse JWT-inloggning med kortlivade token från vårt API | Användaren loggar bara in i Trestad. Matrix-konton skapas endast av backend. |
| Lösenord | Argon2id | Rekommenderad standard (OWASP) |
| 2FA | TOTP, obligatoriskt för Moderator och uppåt, passkeys/WebAuthn senare | Skyddar konton med höga behörigheter |
| Push | Web Push (VAPID) utan meddelandeinnehåll i nyttolasten | Innehållet är krypterat och servern känner inte till det |
| PWA | Serwist (service worker) | Installerbar app, offline-skal |
| Proxy | Caddy | Automatisk TLS, säkerhetshuvuden, en enda ingång |
| Test | Vitest (enhet), Supertest/Fastify-inject (API), Playwright (E2E inklusive mobil) | Säkerhetstester för rolltilldelning körs i CI |
| Drift | Docker Compose, hosting inom EU (t.ex. Hetzner eller Scaleway) | GDPR, enkel drift för en mindre organisation |

### Ansvarsfördelning

| Funktion | Var den byggs |
|---|---|
| Konton, inbjudningar, sessioner, 2FA | Trestad API |
| Roller, behörigheter, verifiering | Trestad API (enda källan till sanning) |
| Kvällslista, säsongslista, förarregister | Trestad API (strukturerad data, inte chatt) |
| Kanalstruktur, kategorier, kanalbehörigheter | Trestad API, som synkroniserar Matrix-rum |
| Meddelanden, reaktioner, svar, redigering, fästning, "skriver…", olästa | Matrix (krypterat i klienten) |
| Revisionslogg, säkerhetslogg, statistik | Trestad API |
| Rapporter och varningar | Trestad API (innehållet delas frivilligt av den som rapporterar) |

### Planerad mappstruktur

```
trestad-meets/
├─ apps/
│  ├─ web/            Next.js-klienten (chatt, listor, adminpanel)
│  └─ api/            Fastify-backend
├─ packages/
│  ├─ shared/         Zod-scheman, behörighetsnycklar, typer
│  ├─ db/             SQL-migreringar med säkerhetsregler, grunddata (endast struktur, inga användare)
│  └─ ui/             Delade UI-komponenter och designtokens
├─ infra/
│  ├─ docker-compose.yml
│  ├─ synapse/        Synapse-konfiguration
│  └─ caddy/
└─ docs/
```

## 4. Designprinciper för gränssnittet

- Mörkt tema som standard: bakgrund `#0B0B0D`, ytor `#141417` och `#1C1C21`, linjer `#2A2A31`, text `#E7E7EA` och `#9A9AA3`, en diskret accentfärg (förslag: kall blå `#5B8CFF`) samt semantiska färger för fara och varning. Ljust tema som alternativ.
- Discord-liknande layout på dator: smal ikonlist, kanallista med kategorier, chattyta och en högerpanel som kan fällas ut (medlemmar, trådar, fästa meddelanden).
- På mobil: en vy i taget, bottennavigering och svepgester.
- Animationer på 120–180 ms, bara för övergångar och återkoppling.
- Adminpanelen är en separat vy med sidomeny, tabeller med sök och filter samt sidopaneler för redigering. Stora tydliga åtgärder och bekräftelsedialog vid allt som är destruktivt.
- All text på svenska, samlad i en översättningsfil så att inga strängar hårdkodas i komponenterna.
