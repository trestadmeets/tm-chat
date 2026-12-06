import type { Permission, RoleKey, VerificationStatus, UserStatus } from './permissions';

export interface SessionInfo {
  user: {
    id: string;
    username: string;
    displayName: string;
    email: string | null;
    statusText: string | null;
    theme: 'mork' | 'ljus' | 'system';
    status: UserStatus;
    mustChangePassword: boolean;
  };
  roles: RoleKey[];
  permissions: Permission[];
  verification: VerificationStatus;
  mfa: { enabled: boolean; requiredForRole: boolean; verifiedThisSession: boolean };
  csrfToken: string;
}

export interface ApiError { error: string; message: string; details?: unknown }
