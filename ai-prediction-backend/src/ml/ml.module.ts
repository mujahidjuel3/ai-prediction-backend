import { Module } from '@nestjs/common';
import { InstitutionalPredictionController } from './institutional-prediction.controller';
import { InstitutionalPredictionService } from './institutional-prediction.service';
import { MlClientService } from './ml-client.service';
import { ModelActivationService } from './model-activation.service';

@Module({
  controllers: [InstitutionalPredictionController],
  providers: [MlClientService, InstitutionalPredictionService, ModelActivationService],
  exports: [MlClientService, InstitutionalPredictionService, ModelActivationService],
})
export class MlModule {}
