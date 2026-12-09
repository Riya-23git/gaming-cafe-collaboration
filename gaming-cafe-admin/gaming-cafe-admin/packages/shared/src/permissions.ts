import type { StaffRole } from '@gcs/types';

/**
 * RBAC permission catalogue for cafe staff. Enforced on the backend; frontends only use it to
 * hide controls. Owners implicitly hold every permission.
 */
export const PERMISSIONS = [
  'dashboard:view',
  'floor:view',
  'session:operate',
  'booking:view',
  'booking:manage',
  'booking:refund',
  'pos:operate',
  'station:manage',
  'game:manage',
  'pricing:manage',
  'menu:manage',
  'inventory:manage',
  'order:manage',
  'customer:view',
  'customer:manage',
  'staff:manage',
  'shift:operate',
  'finance:view',
  'expense:manage',
  'report:export',
  'content:manage',
  'branding:manage',
  'settings:manage',
  'integrations:manage',
  'billing:manage',
  'audit:view',
  // Own check-in / check-out.
  'attendance:self',
  // View every member's attendance, record or correct entries.
  'attendance:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const MANAGER: readonly Permission[] = PERMISSIONS.filter(
  (p) => !['staff:manage', 'settings:manage', 'integrations:manage', 'billing:manage', 'branding:manage'].includes(p),
);

/** Counter staff (the original "Staff" role): floor, sessions, bookings, POS and cash shift. */
const STAFF: readonly Permission[] = [
  'dashboard:view',
  'floor:view',
  'session:operate',
  'booking:view',
  'booking:manage',
  'pos:operate',
  'order:manage',
  'customer:view',
  'shift:operate',
  'attendance:self',
];

/** Front desk: bookings, customers and collecting payments; no refunds, finance reports or settings. */
const RECEPTIONIST: readonly Permission[] = [
  'dashboard:view',
  'floor:view',
  'booking:view',
  'booking:manage',
  'pos:operate',
  'customer:view',
  'customer:manage',
  'shift:operate',
  'attendance:self',
];

/** Floor staff: start / extend / end sessions on the stations; can see bookings but not take money. */
const GAMING_STAFF: readonly Permission[] = ['dashboard:view', 'floor:view', 'session:operate', 'booking:view', 'attendance:self'];

export const ROLE_PERMISSIONS: Readonly<Record<StaffRole, readonly Permission[]>> = {
  OWNER: PERMISSIONS,
  MANAGER,
  STAFF,
  RECEPTIONIST,
  GAMING_STAFF,
};

export const ROLE_LABEL: Readonly<Record<StaffRole, string>> = {
  OWNER: 'Tenant admin (owner)',
  MANAGER: 'Manager',
  RECEPTIONIST: 'Receptionist',
  GAMING_STAFF: 'Gaming staff',
  STAFF: 'Counter staff',
};

export interface PermissionOverrides {
  grant?: Permission[];
  revoke?: Permission[];
}

export function hasPermission(role: StaffRole, permission: Permission, overrides?: PermissionOverrides): boolean {
  if (role === 'OWNER') return true; // owners can never be locked out by overrides
  if (overrides?.revoke?.includes(permission)) return false;
  if (overrides?.grant?.includes(permission)) return true;
  return ROLE_PERMISSIONS[role].includes(permission);
}
