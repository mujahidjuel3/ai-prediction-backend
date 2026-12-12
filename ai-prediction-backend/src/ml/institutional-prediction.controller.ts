import { Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { InstitutionalPredictionService } from './institutional-prediction.service';

@ApiTags('academic-predictions')
@Controller('academic-predictions')
export class InstitutionalPredictionController {
  constructor(private readonly predictions: InstitutionalPredictionService) {}

  @Roles(Role.ADMIN, Role.TEACHER)
  @Get('readiness')
  readiness(@CurrentUser() actor: AuthUser) {
    return this.predictions.readiness(actor);
  }

  @Roles(Role.ADMIN, Role.TEACHER, Role.STUDENT)
  @Get('students/:studentId')
  student(@CurrentUser() actor: AuthUser, @Param('studentId') studentId: string, @Query('target') target?: string) {
    return this.predictions.student(actor, studentId, target);
  }

  @Roles(Role.ADMIN)
  @Get('students/:studentId/candidate')
  candidate(@CurrentUser() actor: AuthUser, @Param('studentId') studentId: string) {
    return this.predictions.candidatePrediction(actor, studentId);
  }

  @Roles(Role.ADMIN)
  @Post('train')
  train(@CurrentUser() actor: AuthUser) {
    return this.predictions.train(actor);
  }
}
