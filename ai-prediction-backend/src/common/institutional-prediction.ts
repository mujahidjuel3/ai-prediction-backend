import { Prisma } from '@prisma/client';

/**
 * Keeps synthetic demo predictions in the database and out of institutional reads.
 * A row is synthetic when its model metrics, explanation, or feature snapshot says so.
 */
export function excludeSyntheticPredictions(where: Prisma.PredictionWhereInput = {}): Prisma.PredictionWhereInput {
  return {
    ...where,
    NOT: {
      OR: [
        { modelVersion: { metrics: { path: ['isSynthetic'], equals: true } } },
        { explanation: { path: ['isSynthetic'], equals: true } },
        { featureSnapshot: { path: ['isSynthetic'], equals: true } },
      ],
    },
  };
}
