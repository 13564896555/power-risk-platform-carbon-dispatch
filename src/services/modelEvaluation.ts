import type { FactorAnalysis } from '../types';

export const MODEL_EVALUATION_URL = '/data/model-evaluation.json';

export interface EvaluationFactor extends FactorAnalysis {
  rawValue: number;
}

export interface CalibratedCityFactors {
  city: string;
  sampleDays: number;
  sampleHours: number;
  factors: EvaluationFactor[];
}

export interface UncertaintyBand {
  mean: number;
  p05: number;
  p95: number;
}

export interface UncertaintyYear {
  year: number;
  sampleDays: number;
  renewableShare: UncertaintyBand;
  shortageHoursPerDay: UncertaintyBand;
  dailyShortageGapMW: UncertaintyBand;
}

export interface ModelEvaluation {
  metadata: {
    generatedAt: string;
    startDate: string;
    endDate: string;
    source: string;
    method: string;
    uncertainty: string;
  };
  factorCalibration: {
    definitions: Record<string, string>;
    cities: CalibratedCityFactors[];
  };
  uncertainty: {
    province: UncertaintyYear[];
    cities: Array<{ city: string; years: UncertaintyYear[] }>;
  };
}

export function findCityEvaluation(evaluation: ModelEvaluation | null, city: string): CalibratedCityFactors | null {
  return evaluation?.factorCalibration.cities.find((item) => item.city === city) ?? null;
}

export function findProvinceUncertainty(evaluation: ModelEvaluation | null, year: number): UncertaintyYear | null {
  return evaluation?.uncertainty.province.find((item) => item.year === year) ?? null;
}
