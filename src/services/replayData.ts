import type { LongTermRisk, RiskLevel, ShortTermRisk } from '../types';

export const REPLAY_DATA_URL = '/data/two-year-supply-demand.json';

export interface ReplayDay {
  date: string;
  loadMWh: number;
  supplyMWh: number;
  solarMWh: number;
  windMWh: number;
  thermalMWh: number;
  avgGapMW: number;
  minGapMW: number;
  maxLoadMW: number;
  renewableShare: number;
  riskHours: number;
  criticalHours: number;
}

export interface ReplayCapacity {
  pvMW: number;
  windMW: number;
  thermalMW: number;
  baseLoadMW: number;
}

export interface ReplayCity {
  city: string;
  capacity: ReplayCapacity;
  days: ReplayDay[];
}

export interface ReplayPayload {
  metadata: {
    startDate: string;
    endDate: string;
    timezone: string;
    source: string;
  };
  cities: ReplayCity[];
  provinceDaily: ReplayDay[];
  provinceMonthly: ReplayMonth[];
}

export interface ReplayMonth {
  month: string;
  loadMWh: number;
  supplyMWh: number;
  solarMWh: number;
  windMWh: number;
  thermalMWh: number;
  avgGapMW: number;
  minGapMW: number;
  maxLoadMW: number;
  renewableShare: number;
  riskHours: number;
  criticalHours: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits = 1): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

export function riskLevelFromScore(score: number): RiskLevel {
  if (score >= 80) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 40) return 'medium';
  if (score >= 20) return 'moderate';
  return 'low';
}

function riskScore(rows: ReplayDay[]): number {
  if (rows.length === 0) return 0;
  const totalHours = rows.length * 24;
  const criticalRatio = rows.reduce((sum, row) => sum + row.criticalHours, 0) / totalHours;
  const shortageRatio = rows.reduce((sum, row) => {
    const denominator = Math.max(row.maxLoadMW, 1);
    return sum + Math.min(1, Math.max(0, -row.avgGapMW) / denominator);
  }, 0) / rows.length;
  return round(clamp(20 + criticalRatio * 60 + shortageRatio * 20, 0, 100));
}

function yearRows(rows: ReplayDay[], year: number): ReplayDay[] {
  return rows.filter((row) => row.date.startsWith(`${year}-`));
}

export function buildYearRisk(city: ReplayCity, year: number): LongTermRisk {
  const rows = yearRows(city.days, year);
  const score = riskScore(rows);
  const averageGap = rows.length > 0
    ? rows.reduce((sum, row) => sum + row.avgGapMW, 0) / rows.length
    : 0;
  return {
    city: city.city,
    forecastYear: year,
    riskLevel: riskLevelFromScore(score),
    riskScore: score,
    supplyDemandGap: round(Math.max(0, -averageGap)),
    confidence: rows.length > 0 ? round((rows.length / 365) * 100) : 0,
  };
}

export function buildReplayYearRisks(cities: ReplayCity[], year: number): LongTermRisk[] {
  return cities.map((city) => buildYearRisk(city, year));
}

function mondayKey(date: string): string {
  const parsed = new Date(`${date}T00:00:00`);
  const offset = (parsed.getDay() + 6) % 7;
  parsed.setDate(parsed.getDate() - offset);
  return parsed.toISOString().slice(0, 10);
}

export function buildWeeklyRisks(cities: ReplayCity[], year: number): ShortTermRisk[] {
  const result: ShortTermRisk[] = [];
  for (const city of cities) {
    const groups = new Map<string, ReplayDay[]>();
    for (const row of yearRows(city.days, year)) {
      const key = mondayKey(row.date);
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    for (const [weekStart, rows] of groups) {
      const score = riskScore(rows);
      const averageGap = rows.reduce((sum, row) => sum + row.avgGapMW, 0) / rows.length;
      result.push({
        city: city.city,
        weekStart,
        riskLevel: riskLevelFromScore(score),
        riskScore: score,
        supplyDemandGap: round(Math.max(0, -averageGap)),
        warningLabel: score >= 80 ? '红色预警' : score >= 60 ? '橙色预警' : score >= 40 ? '黄色预警' : score >= 20 ? '蓝色预警' : '无预警',
      });
    }
  }
  return result.sort((a, b) => a.weekStart.localeCompare(b.weekStart) || b.riskScore - a.riskScore);
}

export function availableYears(payload: ReplayPayload | null): number[] {
  if (!payload) return [];
  const years = new Set(payload.provinceDaily.map((row) => Number(row.date.slice(0, 4))));
  return [...years].sort((a, b) => a - b);
}
