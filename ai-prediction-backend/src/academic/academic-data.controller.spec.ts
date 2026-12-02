import { ForbiddenException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { AcademicDataController, CourseResultDto, SummaryDto } from './academic-data.controller';

const ENROLLMENT_ID = '6f1e8c2a-7b34-4d5e-8f90-1a2b3c4d5e6f';
const STUDENT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const TERM_ID = '11111111-2222-4333-8444-555555555555';

describe('academic record UUID validation', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

  it('rejects a student number or other non-UUID enrollment id and accepts the enrollment UUID', async () => {
    await expect(pipe.transform({ enrollmentId: 'IST-2020-001', letterGrade: 'B' }, { type: 'body', metatype: CourseResultDto })).rejects.toThrow();
    await expect(pipe.transform({ enrollmentId: '1', letterGrade: 'B' }, { type: 'body', metatype: CourseResultDto })).rejects.toThrow();
    await expect(pipe.transform({ enrollmentId: ENROLLMENT_ID, letterGrade: 'B', gradePoint: 3 }, { type: 'body', metatype: CourseResultDto })).resolves.toMatchObject({
      enrollmentId: ENROLLMENT_ID,
      letterGrade: 'B',
      gradePoint: 3,
    });
  });

  it('requires database UUIDs for the student and term on a GPA record', async () => {
    await expect(pipe.transform({ studentId: 'IST-2020-001', termId: TERM_ID, gpa: 3 }, { type: 'body', metatype: SummaryDto })).rejects.toThrow();
    await expect(pipe.transform({ studentId: STUDENT_ID, termId: 'Spring 2020', gpa: 3 }, { type: 'body', metatype: SummaryDto })).rejects.toThrow();
    await expect(pipe.transform({ studentId: STUDENT_ID, termId: TERM_ID, gpa: 3 }, { type: 'body', metatype: SummaryDto })).resolves.toMatchObject({
      studentId: STUDENT_ID,
      termId: TERM_ID,
      gpa: 3,
    });
  });

  it('keeps course result writes limited to administrators', () => {
    const guard = new RolesGuard(new Reflector());
    const context = (role: string) => ({
      getHandler: () => AcademicDataController.prototype.saveCourseResult,
      getClass: () => AcademicDataController,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    });
    expect(new Reflector().get(ROLES_KEY, AcademicDataController.prototype.saveCourseResult)).toEqual([Role.ADMIN]);
    expect(guard.canActivate(context('ADMIN') as never)).toBe(true);
    expect(() => guard.canActivate(context('TEACHER') as never)).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context('STUDENT') as never)).toThrow(ForbiddenException);
  });
});
