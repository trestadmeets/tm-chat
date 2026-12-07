# Fas 1 – Databasmodell

Trestad-databasen (PostgreSQL) innehåller **inga meddelandetexter**. Meddelanden ligger endast som chiffertext i Synapse. Fullständigt SQL-utkast finns i `schema-utkast.sql`.

## Översikt

```
users ─┬─ user_profiles
       ├─ credentials, mfa_totp, sessions, login_attempts
       ├─ user_roles ──────── roles ── role_permissions ── permissions
       ├─ user_permission_overrides ─────────────────────── permissions
       ├─ user_verifications (aktuell status)
       ├─ verification_events (historik, append-only)
       ├─ driver_profiles ── driver_notes (begränsad åtkomst)
       ├─ evening_participants ── evenings
       ├─ season_participants ── seasons
       ├─ notifications, notification_preferences, push_subscriptions
       ├─ reports, warnings
       └─ data_export_requests

channel_categories ── channels ─┬─ channel_role_access ── roles
                                ├─ channel_user_access ── users
                                └─ channel_members (speglar Matrix-medlemskap)

invitations
audit_log        (append-only, hashkedjad)
security_log     (append-only)
```

## Tabeller

### Identitet och inloggning
| Tabell | Innehåll |
|---|---|
| `users` | id (UUID), username (unik, skiftlägesokänslig), email (unik), matrix_user_id, status (`aktiv`, `inaktiverad`, `raderad`), perm_version (heltal som räknas upp vid varje behörighetsändring), skapad och senast aktiv |
| `user_profiles` | visningsnamn, avatar, statusrad, tema, språk |
| `credentials` | Argon2id-hash, tidpunkt för lösenordsbyte |
| `mfa_totp` | TOTP-hemlighet krypterad med applikationsnyckel (KMS eller env-nyckel), återställningskoder som hashar |
| `sessions` | Token-hash (aldrig själva token), user_id, enhetsbeskrivning, IP-prefix, skapad, senast använd, utgår, återkallad |
| `login_attempts` | För brute force-skydd: användarnamn (hashat), IP, tid, utfall |
| `invitations` | Token-hash, skapad av, e-post (valfritt), utgår, max antal användningar, använd av. **Ger alltid bara BAS**, aldrig någon annan roll. |

### Roller och behörigheter
| Tabell | Innehåll |
|---|---|
| `roles` | key (`bas`, `forare`, `kvallslista`, `sasongslista`, `moderator`, `administrator`, `superadmin`), namn, rank, `is_protected`, `requires_verification`, `assign_permission` (vilken behörighet som krävs för att tilldela rollen), `is_system` |
| `permissions` | key (t.ex. `channel.driver.read`, `evening.view`), beskrivning, kategori |
| `role_permissions` | koppling roll ↔ behörighet |
| `user_roles` | **En rad per tilldelning med full historik**: user_id, role_id, granted_by, granted_at, revoked_by, revoked_at, revoke_reason, note. Unikt index på (user_id, role_id) där `revoked_at IS NULL`. CHECK: `granted_by <> user_id`. |
| `user_permission_overrides` | Individuella undantag: user_id, permission_id, effect (`allow` eller `deny`), granted_by, tidpunkter. Deny vinner alltid. |

### Verifiering
| Tabell | Innehåll |
|---|---|
| `user_verifications` | En rad per användare: status (`ej_verifierad`, `vantar_fysisk_verifiering`, `verifierad`, `avslagen`, `aterkallad`), senast ändrad av, senast ändrad, intern anteckning |
| `verification_events` | Append-only: user_id, utförd av, tidpunkt, typ (`verifiera`, `avsla`, `aterkalla`, `markera_vantande`), tidigare status, ny status, anteckning |

Status `vantar_fysisk_verifiering` kan **bara sättas av en administratör**, till exempel när ett möte är bokat. Det finns ingen tabell, endpoint eller knapp där en användare kan begära något.

### Kanaler och gruppchattar
| Tabell | Innehåll |
|---|---|
| `channel_categories` | ALLMÄNT, INTERNT, ADMIN samt egna kategorier, sorteringsordning |
| `channels` | id, matrix_room_id, kind (`kanal`, `privat_grupp`, `offentlig_grupp`, `dm`), category_id, namn, beskrivning, avatar, is_hidden, is_archived, is_locked, is_encrypted, created_by, tidpunkter |
| `channel_role_access` | channel_id, role_id, can_view, can_read, can_write, can_moderate |
| `channel_user_access` | Samma flaggor för enskilda användare (allow eller deny) |
| `channel_members` | Önskat medlemskap beräknat från behörigheter. En avstämningsjobb synkar det mot Matrix. |

DM-rum registreras bara med metadata (deltagare och Matrix-rums-id) för att kunna stänga åtkomst. Inget innehåll lagras.

### Listor och förarregister
| Tabell | Innehåll |
|---|---|
| `driver_profiles` | user_id (1:1), fordon, modell, `reg_number_enc`, `contact_enc` (krypterade i vila med applikationsnyckel), status (`aktiv`, `vilande`, `avstangd`), uppdaterad av |
| `driver_notes` | Interna anteckningar, author_id, synliga endast med `driver.notes.read` |
| `evenings` | Datum, titel, beskrivning, status (`planerad`, `bekraftad`, `genomford`, `installd`), created_by |
| `evening_participants` | evening_id, user_id, roll i kvällen (förare eller deltagare), status (`anmald_av_admin`, `bekraftad`, `reserv`, `fravarande`), added_by, added_at, note. Constraint/trigger: `added_by <> user_id`. |
| `seasons` | Namn, start, slut, status (`kommande`, `aktiv`, `avslutad`) |
| `season_participants` | season_id, user_id, status (`aktiv`, `inaktiv`), added_by, added_at, note, kopplad förarprofil |

**Skillnad mellan behörighet och listpost:** Rollen `KVÄLLSLISTA` eller `SÄSONGSLISTA` i `user_roles` är själva listposten för behörigheten. `KVÄLLSLISTA` har `expires_at` 24 timmar efter tilldelningen och tas sedan bort automatiskt. Den innehåller användare, tilldelande administratör, datum, status och anteckning, precis som kravet anger. `evening_participants` och `season_participants` anger vem som deltar i en specifik kväll eller säsong. Båda hanteras bara av administratörer.

### Moderering, notifikationer, loggar
| Tabell | Innehåll |
|---|---|
| `reports` | Rapporterare, Matrix-event-id, rum, orsak, innehåll som rapportören frivilligt delat (krypterat i vila), status, hanterad av |
| `warnings` | Användare, utfärdad av, orsak, allvarlighet, utgår |
| `notifications` | Mottagare, typ, länk, läst. **Ingen meddelandetext.** |
| `notification_preferences` | Per användare och per kanal: alla, omnämnanden, av |
| `push_subscriptions` | Web Push-endpoint och nycklar |
| `audit_log` | id, tidpunkt, actor_id, action, target_user_id, target_type, target_id, before (JSONB), after (JSONB), IP-prefix, `prev_hash`, `hash` |
| `security_log` | Inloggningar, misslyckade försök, låsningar, 2FA-ändringar, återkallade enheter |
| `data_export_requests` | GDPR-export: status, skapad, fil, utgår |

## Skydd i databasen (inte bara i koden)

1. **Ingen självtilldelning:** `CHECK (granted_by IS DISTINCT FROM user_id)` på `user_roles`, `user_permission_overrides`, `evening_participants` och `season_participants`.
2. **Verifieringskrav:** En trigger på `user_roles` vägrar att aktivera en roll med `requires_verification = true` om användaren inte har status `verifierad`.
3. **BAS kan inte tas bort:** En trigger hindrar återkallning av `bas` så länge kontot finns.
4. **Revisionsloggen är append-only:** Applikationens databasroll har bara `INSERT` och `SELECT` på `audit_log`, `security_log` och `verification_events`. `UPDATE`, `DELETE` och `TRUNCATE` är återkallade, och en trigger stoppar dem även för tabellägaren. En SHA-256-hashkedja gör manipulation upptäckbar.
5. **Skilda databasroller:** `trestad_app` (körs av API:t) och `trestad_migrator` (bara migreringar). Superanvändaren används aldrig av applikationen.
6. **Transaktioner:** Rolländring, uppräkning av perm_version och revisionsloggpost skrivs i **samma transaktion**. Om något misslyckas sparas ingenting.
