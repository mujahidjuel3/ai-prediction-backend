import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { WorkflowsModule } from '../workflows/workflows.module';
import { AcademicDataController } from './academic-data.controller';
import { AcademicDataService } from './academic-data.service';
import { AcademicController } from './academic.controller';
import { AcademicRiskController } from './academic-risk.controller';
import { AcademicRiskEmailService } from './academic-risk-email.service';
import { AcademicRiskService } from './academic-risk.service';
import { AcademicSummaryService } from './academic-summary.service';
import { GradingService } from './grading.service';

@Module({
  imports: [AuthModule, WorkflowsModule],
  controllers: [AcademicController, AcademicRiskController, AcademicDataController],
  providers: [GradingService, AcademicSummaryService, AcademicRiskService, AcademicRiskEmailService, AcademicDataService],
  exports: [GradingService, AcademicSummaryService, AcademicRiskService],
})
export class AcademicModule {}
