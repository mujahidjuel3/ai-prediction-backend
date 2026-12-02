import { Module } from '@nestjs/common';
import { InstitutionalPredictionController } from './institutional-prediction.controller';
import { InstitutionalPredictionService } from './institutional-prediction.service';
import { MlClientService } from './ml-client.service';

@Module({
  controllers: [InstitutionalPredictionController],
  providers: [MlClientService, InstitutionalPredictionService],
  exports: [MlClientService, InstitutionalPredictionService],
})
export class MlModule {}
