import { BadRequestException } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';

/** Case-insensitive match against stored student fields. There is no phone column. */
function tokenMatch(token: string): Prisma.StudentWhereInput {
  return {
    OR: [
      { name: { contains: token, mode: 'insensitive' } },
      { studentNumber: { contains: token, mode: 'insensitive' } },
      { email: { contains: token, mode: 'insensitive' } },
      { user: { is: { email: { contains: token, mode: 'insensitive' } } } },
      { user: { is: { name: { contains: token, mode: 'insensitive' } } } },
    ],
  };
}

export function studentListWhere(input: {
  role: Role | `${Role}`;
  actorId: string;
  q?: string;
  departmentId?: string;
  status?: string;
}): Prisma.StudentWhereInput {
  let statusFilter: Prisma.StudentWhereInput = { status: 'ACTIVE' };
  if (input.role === Role.ADMIN) {
    const normalized = (input.status ?? 'ACTIVE').trim().toUpperCase();
    if (!['ACTIVE', 'INACTIVE', 'ALL'].includes(normalized)) {
      throw new BadRequestException('status must be ACTIVE, INACTIVE, or ALL');
    }
    statusFilter = normalized === 'ALL' ? {} : { status: normalized as 'ACTIVE' | 'INACTIVE' };
  } else if (input.status && input.status.trim().toUpperCase() !== 'ACTIVE') {
    throw new BadRequestException('Teachers may only list active students');
  }

  const tokens = (input.q ?? '').trim().split(/\s+/).filter(Boolean);
  return {
    ...statusFilter,
    ...(input.role === Role.TEACHER
      ? { enrollments: { some: { status: 'ENROLLED' as const, offering: { teacher: { userId: input.actorId } } } } }
      : {}),
    ...(input.departmentId ? { departmentId: input.departmentId } : {}),
    ...(tokens.length ? { AND: tokens.map(tokenMatch) } : {}),
  };
}
