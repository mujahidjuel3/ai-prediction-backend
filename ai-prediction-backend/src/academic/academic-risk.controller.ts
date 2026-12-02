import { Body, Controller, Get, Headers, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Equals, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { Role } from '@prisma/client';
import { Roles } from '../common/decorators/roles.decorator';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AcademicRiskEmailService } from './academic-risk-email.service';
import { AcademicRiskService } from './academic-risk.service';

class AnalyzeRiskDto {
  @IsUUID() termId!: string;
  @IsOptional() @IsUUID() studentId?: string;
}

class SendRiskAlertEmailDto {
  @IsUUID() termId!: string;
  @IsUUID() alertId!: string;
  @Equals(true) confirm!: boolean;
  @IsString() @Length(64, 64) previewHash!: string;
}

@ApiTags('academic-risk')
@UseGuards(JwtAuthGuard)
@Controller('academic-risk')
export class AcademicRiskController {
  constructor(private readonly risk: AcademicRiskService, private readonly riskEmail: AcademicRiskEmailService) {}

  @Roles(Role.ADMIN, Role.TEACHER)
  @Post('analyze')
  async analyze(@CurrentUser() actor: AuthUser, @Body() dto: AnalyzeRiskDto) {
    return { data: await this.risk.analyze(actor, dto.termId, dto.studentId) };
  }

  @Roles(Role.ADMIN, Role.TEACHER)
  @Get('summary')
  summary(@CurrentUser() actor: AuthUser) {
    return this.risk.summary(actor);
  }

  @Roles(Role.ADMIN)
  @Get('email-deliveries')
  deliveries(@CurrentUser() actor: AuthUser) {
    return this.riskEmail.history(actor);
  }

  @Roles(Role.ADMIN)
  @Get('students/:studentId/email-preview')
  emailPreview(@CurrentUser() actor: AuthUser, @Param('studentId') studentId: string, @Query('termId') termId?: string) {
    return this.riskEmail.preview(actor, studentId, termId);
  }

  @Roles(Role.ADMIN)
  @Post('students/:studentId/send-alert-email')
  sendAlertEmail(
    @CurrentUser() actor: AuthUser,
    @Param('studentId') studentId: string,
    @Body() dto: SendRiskAlertEmailDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.riskEmail.send(actor, studentId, dto, idempotencyKey);
  }

  @Roles(Role.ADMIN, Role.TEACHER)
  @Get('students/:studentId')
  student(@CurrentUser() actor: AuthUser, @Param('studentId') studentId: string, @Query('termId') termId?: string) {
    return this.risk.read(actor, studentId, termId);
  }
}
