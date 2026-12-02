import { BadRequestException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { StudentsController } from './students.controller';
import { studentListWhere } from './student-list-query';

const admin = { id: 'admin-1', email: 'admin@example.test', role: Role.ADMIN };
const departmentId = '11111111-1111-4111-8111-111111111111';

function whereFor(q: string, extra?: { status?: string; departmentId?: string }) {
  return studentListWhere({ role: Role.ADMIN, actorId: admin.id, q, status: extra?.status ?? 'ACTIVE', departmentId: extra?.departmentId });
}

describe('student list search', () => {
  it('matches a full name across stored name tokens', () => {
    const where = whereFor('Rohan Ahmed');
    expect(where.AND).toEqual([
      expect.objectContaining({ OR: expect.arrayContaining([{ name: { contains: 'Rohan', mode: 'insensitive' } }]) }),
      expect.objectContaining({ OR: expect.arrayContaining([{ name: { contains: 'Ahmed', mode: 'insensitive' } }]) }),
    ]);
  });

  it('matches a partial name', () => {
    const where = whereFor('Roh');
    expect(where.AND).toEqual([
      expect.objectContaining({ OR: expect.arrayContaining([{ name: { contains: 'Roh', mode: 'insensitive' } }]) }),
    ]);
  });

  it('matches a student number', () => {
    const where = whereFor('CSE-24001');
    expect(where.AND).toEqual([
      expect.objectContaining({ OR: expect.arrayContaining([{ studentNumber: { contains: 'CSE-24001', mode: 'insensitive' } }]) }),
    ]);
  });

  it('matches profile email and linked account email', () => {
    const where = whereFor('rohan@example.edu');
    expect(where.AND).toEqual([
      expect.objectContaining({
        OR: expect.arrayContaining([
          { email: { contains: 'rohan@example.edu', mode: 'insensitive' } },
          { user: { is: { email: { contains: 'rohan@example.edu', mode: 'insensitive' } } } },
        ]),
      }),
    ]);
  });

  it('is case-insensitive and trims surrounding whitespace', () => {
    const where = whereFor('  rOhAn  ');
    expect(where.AND).toEqual([
      expect.objectContaining({ OR: expect.arrayContaining([{ name: { contains: 'rOhAn', mode: 'insensitive' } }]) }),
    ]);
  });

  it('combines department and status filters with the search', () => {
    const where = whereFor('Rohan', { status: 'INACTIVE', departmentId });
    expect(where.status).toBe('INACTIVE');
    expect(where.departmentId).toBe(departmentId);
    expect(where.AND).toHaveLength(1);
  });

  it('covers the name, student number, and email stored for a newly created student', () => {
    const created = { name: 'Rohan Ahmed', studentNumber: 'CSE-24099', email: 'rohan.ahmed@example.edu' };
    const byName = whereFor(created.name);
    const byNumber = whereFor(created.studentNumber);
    const byEmail = whereFor(created.email);
    expect(JSON.stringify(byName)).toContain(created.name.split(' ')[0]);
    expect(JSON.stringify(byNumber)).toContain(created.studentNumber);
    expect(JSON.stringify(byEmail)).toContain(created.email);
    expect(byName.status).toBe('ACTIVE');
  });

  it('rejects an unknown status without querying', () => {
    expect(() => whereFor('Rohan', { status: 'ARCHIVED' })).toThrow(BadRequestException);
  });
});

describe('StudentsController list pagination', () => {
  function prisma() {
    const student = {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(250),
    };
    return {
      student,
      $transaction: jest.fn((operations: Promise<unknown>[]) => Promise.all(operations)),
    };
  }

  it('searches past the first 100 rows and returns the filtered total', async () => {
    const db = prisma();
    const controller = new StudentsController(db as never);
    const result = await controller.list(admin, '2', '100', 'Rohan', departmentId, 'ACTIVE');
    const where = studentListWhere({ role: Role.ADMIN, actorId: admin.id, q: 'Rohan', departmentId, status: 'ACTIVE' });
    expect(db.student.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 100, take: 100 }));
    expect(db.student.count).toHaveBeenCalledWith({ where });
    expect(result.meta).toEqual({ page: 2, pageSize: 100, total: 250, totalPages: 3 });
  });

  it('applies department and status before pagination', async () => {
    const db = prisma();
    db.student.count.mockResolvedValue(4);
    const controller = new StudentsController(db as never);
    const result = await controller.list(admin, '1', '25', '  Ahmed ', departmentId, 'INACTIVE');
    const where = studentListWhere({ role: Role.ADMIN, actorId: admin.id, q: '  Ahmed ', departmentId, status: 'INACTIVE' });
    expect(db.student.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 0, take: 25 }));
    expect(result.meta).toEqual({ page: 1, pageSize: 25, total: 4, totalPages: 1 });
  });
});
