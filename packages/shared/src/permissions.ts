/**
 * Behörighetsnycklar och standardroller.
 *
 * Detta är den kodsida som speglar grunddata i databasmigreringen
 * (packages/db/migrations/0001_grund.sql). Ett test i apps/api kontrollerar
 * att databasen och denna fil är identiska, så att de aldrig glider isär.
 *
 * grantRank: lägsta rank en administratör behöver för att ge behörigheten
 *            som individuellt undantag (allow). 100 = endast superadmin.
 * requiresVerification: gäller bara när användaren är fysiskt verifierad (även när den kommer från en roll).
 * En person som inte är verifierad har därför inga behörigheter alls, och ser inga kanaler eller samtal.
 */
export const PERMISSIONS = {
  // Grundläggande (BAS)
  'profile.edit_own': { label: 'Redigera egen profil', category: 'grund', grantRank: 80, requiresVerification: true },
  'dm.send': { label: 'Skicka direktmeddelanden', category: 'grund', grantRank: 80, requiresVerification: true },
  'group.create_private': { label: 'Skapa privata gruppchattar', category: 'grund', grantRank: 80, requiresVerification: true },

  // Förare och listor
  'driver.self.view': { label: 'Se egen förarinformation', category: 'forare', grantRank: 80, requiresVerification: true },
  'driver.registry.view': { label: 'Se förarregistret', category: 'forare', grantRank: 80, requiresVerification: true },
  'evening.view': { label: 'Se kvällslistan', category: 'listor', grantRank: 80, requiresVerification: true },
  'season.view': { label: 'Se säsongslistan', category: 'listor', grantRank: 80, requiresVerification: true },

  // Tävlingar
  'competition.view': { label: 'Se tävlingar', category: 'tavling', grantRank: 80, requiresVerification: true },
  'competition.join': { label: 'Anmäla sig till tävlingar', category: 'tavling', grantRank: 80, requiresVerification: true },
  'competition.manage': { label: 'Skapa och ändra tävlingar', category: 'tavling', grantRank: 100, requiresVerification: true },
  'competition.payments': { label: 'Godkänna och neka betalningar', category: 'tavling', grantRank: 100, requiresVerification: true },
  'competition.results': { label: 'Föra in resultat i tävlingar', category: 'tavling', grantRank: 100, requiresVerification: true },

  // Moderering
  'moderation.reports.handle': { label: 'Hantera rapporter', category: 'moderering', grantRank: 100, requiresVerification: true },
  'moderation.messages.redact': { label: 'Ta bort meddelanden i tilldelade kanaler', category: 'moderering', grantRank: 100, requiresVerification: true },
  'moderation.warnings.manage': { label: 'Hantera varningar', category: 'moderering', grantRank: 100, requiresVerification: true },
  'group.create_public': { label: 'Skapa offentliga gruppchattar', category: 'moderering', grantRank: 100, requiresVerification: true },
  'admin.panel.access': { label: 'Öppna adminpanelen', category: 'admin', grantRank: 100, requiresVerification: true },

  // Administration
  'user.view': { label: 'Se användare', category: 'admin', grantRank: 100, requiresVerification: true },
  'user.manage': { label: 'Hantera användare', category: 'admin', grantRank: 100, requiresVerification: true },
  'verification.manage': { label: 'Hantera verifieringar', category: 'admin', grantRank: 100, requiresVerification: true },
  'permission.override.manage': { label: 'Hantera individuella behörigheter', category: 'admin', grantRank: 100, requiresVerification: true },
  'channel.manage': { label: 'Hantera kanaler', category: 'admin', grantRank: 100, requiresVerification: true },
  'poll.create': { label: 'Skapa omröstningar', category: 'admin', grantRank: 100, requiresVerification: true },
  'race.manage': { label: 'Släppa platser i race hubben', category: 'admin', grantRank: 100, requiresVerification: true },
  'channel.wipe': { label: 'Wipea en kanal (bara superadmin)', category: 'admin', grantRank: 100, requiresVerification: true },
  'mention.everyone': { label: 'Pinga roller och @alla', category: 'admin', grantRank: 100, requiresVerification: true },
  'group.manage': { label: 'Hantera gruppchattar', category: 'admin', grantRank: 100, requiresVerification: true },
  'evening.manage': { label: 'Hantera kvällslistan', category: 'admin', grantRank: 100, requiresVerification: true },
  'season.manage': { label: 'Hantera säsongslistan', category: 'admin', grantRank: 100, requiresVerification: true },
  'driver.registry.manage': { label: 'Hantera förarregistret', category: 'admin', grantRank: 100, requiresVerification: true },
  'driver.sensitive.read': { label: 'Se registreringsnummer och kontaktuppgifter', category: 'admin', grantRank: 100, requiresVerification: true },
  'driver.notes.read': { label: 'Se interna föraranteckningar', category: 'admin', grantRank: 100, requiresVerification: true },
  'invitation.manage': { label: 'Hantera inbjudningar', category: 'admin', grantRank: 100, requiresVerification: true },
  'audit.view': { label: 'Se revisionsloggen', category: 'admin', grantRank: 100, requiresVerification: true },
  'stats.view': { label: 'Se statistik', category: 'admin', grantRank: 100, requiresVerification: true },
  'settings.platform.manage': { label: 'Hantera plattformsinställningar', category: 'admin', grantRank: 100, requiresVerification: true },

  // Rolltilldelning
  'role.assign.forare': { label: 'Tilldela/ta bort FÖRARE', category: 'roller', grantRank: 100, requiresVerification: true },
  'role.assign.kvallslista': { label: 'Tilldela/ta bort KVÄLLSLISTA', category: 'roller', grantRank: 100, requiresVerification: true },
  'role.assign.sasongslista': { label: 'Tilldela/ta bort SÄSONGSLISTA', category: 'roller', grantRank: 100, requiresVerification: true },
  'role.assign.moderator': { label: 'Tilldela/ta bort MODERATOR', category: 'roller', grantRank: 100, requiresVerification: true },
  'role.assign.administrator': { label: 'Tilldela/ta bort ADMINISTRATÖR', category: 'roller', grantRank: 100, requiresVerification: true },
  'role.assign.superadmin': { label: 'Tilldela/ta bort SUPERADMIN', category: 'roller', grantRank: 100, requiresVerification: true },

  // Endast superadmin
  'settings.security.manage': { label: 'Hantera säkerhetsinställningar', category: 'system', grantRank: 100, requiresVerification: true },
  'settings.system.manage': { label: 'Hantera systemkonfiguration', category: 'system', grantRank: 100, requiresVerification: true },
} as const satisfies Record<string, { label: string; category: string; grantRank: number; requiresVerification: boolean }>;

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_KEYS = Object.keys(PERMISSIONS) as Permission[];

export type RoleKey = 'bas' | 'forare' | 'kvallslista' | 'sasongslista' | 'moderator' | 'administrator' | 'superadmin';

const ADMIN_CORE: Permission[] = [
  'driver.registry.view', 'evening.view', 'season.view',
  'moderation.reports.handle', 'moderation.messages.redact', 'moderation.warnings.manage', 'admin.panel.access', 'group.create_public',
  'user.view', 'user.manage', 'verification.manage', 'permission.override.manage',
  'channel.manage', 'group.manage', 'mention.everyone', 'poll.create', 'race.manage', 'evening.manage', 'season.manage',
  'driver.registry.manage', 'driver.sensitive.read', 'driver.notes.read',
  'invitation.manage', 'audit.view', 'stats.view', 'settings.platform.manage',
  'competition.view', 'competition.manage', 'competition.payments', 'competition.results',
  'role.assign.forare', 'role.assign.kvallslista', 'role.assign.sasongslista', 'role.assign.moderator',
];

export const ROLES: Record<RoleKey, {
  name: string; rank: number; requiresVerification: boolean; assignPermission: Permission | null; permissions: Permission[];
}> = {
  bas: { name: 'BAS', rank: 0, requiresVerification: false, assignPermission: null, permissions: ['profile.edit_own', 'dm.send', 'group.create_private'] },
  forare: { name: 'FÖRARE', rank: 10, requiresVerification: true, assignPermission: 'role.assign.forare', permissions: ['driver.self.view', 'driver.registry.view', 'competition.view', 'competition.join'] },
  kvallslista: { name: 'KVÄLLSLISTA', rank: 10, requiresVerification: true, assignPermission: 'role.assign.kvallslista', permissions: [] },
  sasongslista: { name: 'SÄSONGSLISTA', rank: 10, requiresVerification: true, assignPermission: 'role.assign.sasongslista', permissions: [] },
  moderator: { name: 'MODERATOR', rank: 50, requiresVerification: true, assignPermission: 'role.assign.moderator', permissions: ['moderation.reports.handle', 'moderation.messages.redact', 'moderation.warnings.manage', 'admin.panel.access', 'group.create_public'] },
  administrator: { name: 'ADMINISTRATÖR', rank: 80, requiresVerification: true, assignPermission: 'role.assign.administrator', permissions: ADMIN_CORE },
  superadmin: { name: 'SUPERADMIN', rank: 100, requiresVerification: true, assignPermission: 'role.assign.superadmin', permissions: [...ADMIN_CORE, 'role.assign.administrator', 'role.assign.superadmin', 'settings.security.manage', 'settings.system.manage', 'channel.wipe'] },
};

export const ROLE_KEYS = Object.keys(ROLES) as RoleKey[];
/** Roller som en administratör kan slå av/på i användarvyn (BAS hanteras aldrig manuellt). */
export const ASSIGNABLE_ROLE_KEYS: RoleKey[] = ['forare', 'kvallslista', 'sasongslista', 'moderator', 'administrator', 'superadmin'];

export const VERIFICATION_STATUSES = ['ej_verifierad', 'vantar_fysisk_verifiering', 'verifierad', 'avslagen', 'aterkallad'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const VERIFICATION_LABELS: Record<VerificationStatus, string> = {
  ej_verifierad: 'Ej verifierad',
  vantar_fysisk_verifiering: 'Väntar på fysisk verifiering',
  verifierad: 'Verifierad',
  avslagen: 'Avslagen',
  aterkallad: 'Återkallad',
};

export const VERIFICATION_ACTIONS = {
  markera_vantande: { label: 'Markera som väntar på fysisk verifiering', to: 'vantar_fysisk_verifiering' },
  verifiera: { label: 'Verifiera person', to: 'verifierad' },
  avsla: { label: 'Avslå verifiering', to: 'avslagen' },
  aterkalla: { label: 'Återkalla verifiering', to: 'aterkallad' },
} as const satisfies Record<string, { label: string; to: VerificationStatus }>;
export type VerificationAction = keyof typeof VERIFICATION_ACTIONS;

export const USER_STATUSES = ['aktiv', 'inaktiverad', 'raderad'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];
