import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { EnrollmentStatus, Role } from '@prisma/client';
import { IsBoolean, IsEnum, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AcademicDataService } from './academic-data.service';

class EnrollmentStatusDto { @IsEnum(EnrollmentStatus) status!: EnrollmentStatus; }
export class CourseResultDto {
  @IsUUID() enrollmentId!: string;
  @IsOptional() @IsNumber() @Min(0) @Max(100) percentage?: number;
  @IsOptional() @IsString() @MaxLength(4) letterGrade?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(4) gradePoint?: number;
  @IsOptional() @IsBoolean() confirmReplace?: boolean;
}
export class SummaryDto {
  @IsUUID() studentId!: string;
  @IsUUID() termId!: string;
  @IsOptional() @IsNumber() @Min(0) @Max(4) gpa?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(4) cgpa?: number;
  @IsOptional() @IsBoolean() confirmReplace?: boolean;
}

@ApiTags('academic-records')
@UseGuards(JwtAuthGuard)
@Controller('academic-records')
export class AcademicDataController {
  constructor(private readonly records: AcademicDataService) {}

  @Roles(Role.ADMIN, Role.TEACHER)
  @Get('completeness')
  completeness(@CurrentUser() actor: AuthUser) { return this.records.completeness(actor); }

  @Roles(Role.ADMIN, Role.TEACHER)
  @Get('enrollments')
  enrollments(@CurrentUser() actor: AuthUser, @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('q') q?: string, @Query('status') status?: string, @Query('termId') termId?: string) {
    return this.records.enrollments(actor, { page, pageSize, q, status, termId });
  }

  @Roles(Role.ADMIN)
  @Patch('enrollments/:id')
  updateEnrollment(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() dto: EnrollmentStatusDto) {
    return this.records.updateEnrollment(actor, id, dto.status);
  }

  @Roles(Role.ADMIN)
  @Post('course-results')
  saveCourseResult(@CurrentUser() actor: AuthUser, @Body() dto: CourseResultDto) {
    return this.records.saveCourseResult(actor, dto);
  }

  @Roles(Role.ADMIN)
  @Post('summaries')
  saveSummary(@CurrentUser() actor: AuthUser, @Body() dto: SummaryDto) {
    return this.records.saveSummary(actor, dto);
  }

  @Roles(Role.ADMIN)
  @Get('audit')
  history(@CurrentUser() actor: AuthUser, @Query('entityType') entityType?: string, @Query('entityId') entityId?: string) {
    return this.records.history(actor, entityType, entityId);
  }
}
