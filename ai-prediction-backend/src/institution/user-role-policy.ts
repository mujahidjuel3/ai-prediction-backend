import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';

/**
 * Highest-privilege roles in this schema.
 * There is no SUPER_ADMIN / PLATFORM_ADMIN enum value; ADMIN is the privileged role.
 * Privilege grants happen only through the approved bootstrap path, not HTTP user APIs.
 */
export const PRIVILEGED_ROLES: readonly Role[] = [Role.ADMIN];

/** Roles that institution admins may create or assign through HTTP user APIs. */
export const API_ASSIGNABLE_ROLES: readonly Role[] = [Role.STUDENT, Role.TEACHER];

export function isPrivilegedRole(role: Role): boolean {
  return PRIVILEGED_ROLES.includes(role);
}

export function assertApiAssignableRole(role: Role): void {
  if (isPrivilegedRole(role) || !API_ASSIGNABLE_ROLES.includes(role)) {
    throw new ForbiddenException(
      'Administrator accounts cannot be created or granted through this API. Use the approved bootstrap process.',
    );
  }
}

export function assertRoleUpdateAllowed(input: {
  actorId: string;
  targetUserId: string;
  currentRole: Role;
  nextRole?: Role;
}): void {
  const { actorId, targetUserId, currentRole, nextRole } = input;
  if (nextRole === undefined) return;

  if (actorId === targetUserId && nextRole !== currentRole) {
    throw new ConflictException('You cannot change your own role');
  }

  if (isPrivilegedRole(nextRole) && currentRole !== nextRole) {
    throw new ForbiddenException(
      'Administrator privilege cannot be granted through user update. Use the approved bootstrap process.',
    );
  }
}
