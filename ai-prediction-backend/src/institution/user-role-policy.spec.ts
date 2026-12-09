import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import {
  API_ASSIGNABLE_ROLES,
  assertApiAssignableRole,
  assertRoleUpdateAllowed,
  isPrivilegedRole,
  PRIVILEGED_ROLES,
} from './user-role-policy';

describe('user-role-policy', () => {
  it('treats ADMIN as the privileged role and only STUDENT/TEACHER as API-assignable', () => {
    expect(PRIVILEGED_ROLES).toEqual([Role.ADMIN]);
    expect(API_ASSIGNABLE_ROLES).toEqual([Role.STUDENT, Role.TEACHER]);
    expect(isPrivilegedRole(Role.ADMIN)).toBe(true);
    expect(isPrivilegedRole(Role.TEACHER)).toBe(false);
  });

  it('blocks privileged role creation through the API assignable helper', () => {
    expect(() => assertApiAssignableRole(Role.ADMIN)).toThrow(ForbiddenException);
    expect(() => assertApiAssignableRole(Role.STUDENT)).not.toThrow();
    expect(() => assertApiAssignableRole(Role.TEACHER)).not.toThrow();
  });

  it('blocks unauthorized promotion and self-escalation while allowing peer demotion', () => {
    expect(() => assertRoleUpdateAllowed({
      actorId: 'admin-1',
      targetUserId: 'teacher-1',
      currentRole: Role.TEACHER,
      nextRole: Role.ADMIN,
    })).toThrow(ForbiddenException);

    expect(() => assertRoleUpdateAllowed({
      actorId: 'admin-1',
      targetUserId: 'admin-1',
      currentRole: Role.ADMIN,
      nextRole: Role.TEACHER,
    })).toThrow(ConflictException);

    expect(() => assertRoleUpdateAllowed({
      actorId: 'admin-1',
      targetUserId: 'admin-2',
      currentRole: Role.ADMIN,
      nextRole: Role.TEACHER,
    })).not.toThrow();

    expect(() => assertRoleUpdateAllowed({
      actorId: 'admin-1',
      targetUserId: 'teacher-1',
      currentRole: Role.TEACHER,
      nextRole: Role.STUDENT,
    })).not.toThrow();
  });
});
