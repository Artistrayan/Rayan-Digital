import { eq, inArray } from 'drizzle-orm';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_CODES,
  ROLE_CODES,
  type PermissionCode,
  type RoleCode,
} from '../../../../../packages/contracts/index.ts';
import {
  db,
  permissions,
  rolePermissions,
  roles,
  userRoles,
  users,
} from '../../../../../packages/database/index.ts';

const ROLE_NAMES_FA: Record<RoleCode, string> = {
  customer: 'خریدار',
  seller: 'فروشنده',
  admin: 'مدیر سیستم',
  super_admin: 'مدیر ارشد کل',
};

const RBAC_CACHE_TTL_MS = 5 * 60 * 1000;
let rbacEnsuredSignature = '';
let rbacEnsuredAt = 0;

export async function ensureRbacSeeded(): Promise<void> {
  const signature = `${ROLE_CODES.join(',')}|${PERMISSION_CODES.join(',')}`;
  if (rbacEnsuredSignature === signature && Date.now() - rbacEnsuredAt < RBAC_CACHE_TTL_MS) {
    return;
  }

  for (const code of ROLE_CODES) {
    await db
      .insert(roles)
      .values({
        code,
        nameFa: ROLE_NAMES_FA[code],
        description: `System role: ${code}`,
        isSystem: true,
      })
      .onConflictDoNothing({ target: roles.code });
  }

  for (const permCode of PERMISSION_CODES) {
    const [mod] = permCode.split(':');
    await db
      .insert(permissions)
      .values({
        code: permCode,
        module: mod || 'core',
        description: permCode,
      })
      .onConflictDoNothing({ target: permissions.code });
  }

  const allRoles = await db.select().from(roles);
  const allPerms = await db.select().from(permissions);
  const roleByCode = new Map(allRoles.map((r) => [r.code, r.id]));
  const permByCode = new Map(allPerms.map((p) => [p.code, p.id]));

  for (const roleCode of ROLE_CODES) {
    const roleId = roleByCode.get(roleCode);
    if (!roleId) continue;
    for (const permCode of DEFAULT_ROLE_PERMISSIONS[roleCode]) {
      const permId = permByCode.get(permCode);
      if (!permId) continue;
      await db
        .insert(rolePermissions)
        .values({ roleId, permissionId: permId })
        .onConflictDoNothing();
    }
  }

  rbacEnsuredSignature = signature;
  rbacEnsuredAt = Date.now();
}

export async function getUserPermissions(userId: number, primaryRoleCode: string): Promise<PermissionCode[]> {
  await ensureRbacSeeded();

  const assignedRoles = await db
    .select({ roleCode: roles.code, roleId: roles.id })
    .from(userRoles)
    .innerJoin(roles, eq(userRoles.roleId, roles.id))
    .where(eq(userRoles.userId, userId));

  const effectiveRoleCodes = new Set<string>([primaryRoleCode]);
  for (const r of assignedRoles) {
    effectiveRoleCodes.add(r.roleCode);
  }

  const dbRoles = await db
    .select({ id: roles.id, code: roles.code })
    .from(roles)
    .where(inArray(roles.code, Array.from(effectiveRoleCodes)));

  if (dbRoles.length === 0) {
    return [...DEFAULT_ROLE_PERMISSIONS.customer];
  }

  const roleIds = dbRoles.map((r) => r.id);
  const permRows = await db
    .select({ code: permissions.code })
    .from(rolePermissions)
    .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(inArray(rolePermissions.roleId, roleIds));

  const uniquePerms = new Set<PermissionCode>();
  for (const row of permRows) {
    uniquePerms.add(row.code as PermissionCode);
  }

  return Array.from(uniquePerms);
}

export async function assignRoleToUser(
  targetUserId: number,
  roleCode: RoleCode,
  assignedByUserId: number | null,
): Promise<void> {
  await ensureRbacSeeded();
  const [roleRow] = await db.select().from(roles).where(eq(roles.code, roleCode)).limit(1);
  if (!roleRow) {
    throw new Error(`Role not found: ${roleCode}`);
  }

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ roleCode, updatedAt: new Date() })
      .where(eq(users.id, targetUserId));

    await tx
      .insert(userRoles)
      .values({
        userId: targetUserId,
        roleId: roleRow.id,
        assignedBy: assignedByUserId,
      })
      .onConflictDoNothing();
  });
}

export async function listRolesWithPermissions() {
  await ensureRbacSeeded();
  const allRoles = await db.select().from(roles);
  const mappings = await db
    .select({
      roleId: rolePermissions.roleId,
      permCode: permissions.code,
    })
    .from(rolePermissions)
    .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id));

  return allRoles.map((r) => ({
    ...r,
    permissions: mappings.filter((m) => m.roleId === r.id).map((m) => m.permCode),
  }));
}
