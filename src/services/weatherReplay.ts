import type { ExtremeWeather, WeatherHistory } from '../types';

export const WEATHER_REPLAY_URL = '/data/weather-history-two-year.json';

export interface WeatherReplayRecord {
  date: string;
  avgTemp: number;
  maxTemp: number;
  minTemp: number;
  precipitation: number;
  avgWindSpeed: number;
  avgWindSpeed100m: number;
  avgGhi: number;
  maxGhi: number;
  rainHours: number;
  heatwave: boolean;
  coldwave: boolean;
  weatherCodeMode: number;
}

export interface WeatherReplayCity {
  city: string;
  latitude: number;
  longitude: number;
  records: WeatherReplayRecord[];
}

export interface WeatherReplayPayload {
  metadata: {
    generatedAt: string;
    startDate: string;
    endDate: string;
    timezone: string;
    source: string;
  };
  cities: WeatherReplayCity[];
}

interface MonthlyAccumulator {
  count: number;
  avgTemp: number;
  maxTemp: number;
  minTemp: number;
  precipitation: number;
}

function round(value: number, digits = 1): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

export function buildMonthlyWeatherHistory(
  payload: WeatherReplayPayload | null,
  cityName: string,
): WeatherHistory | null {
  const city = payload?.cities.find((item) => item.city === cityName);
  if (!city) return null;

  const monthly = new Map<string, MonthlyAccumulator>();
  for (const record of city.records) {
    const month = record.date.slice(0, 7);
    const current = monthly.get(month) ?? {
      count: 0, avgTemp: 0, maxTemp: -Infinity, minTemp: Infinity, precipitation: 0,
    };
    current.count += 1;
    current.avgTemp += record.avgTemp;
    current.maxTemp = Math.max(current.maxTemp, record.maxTemp);
    current.minTemp = Math.min(current.minTemp, record.minTemp);
    current.precipitation += record.precipitation;
    monthly.set(month, current);
  }

  return {
    city: cityName,
    records: [...monthly.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({
      date,
      avgTemp: round(value.avgTemp / value.count),
      maxTemp: round(value.maxTemp),
      minTemp: round(value.minTemp),
      precipitation: round(value.precipitation),
    })),
  };
}

function addEvent(
  buckets: Map<number, Map<string, { count: number; severity: number }>>,
  year: number,
  type: string,
  severity: number,
): void {
  const yearBucket = buckets.get(year) ?? new Map<string, { count: number; severity: number }>();
  const current = yearBucket.get(type) ?? { count: 0, severity: 0 };
  current.count += 1;
  current.severity += severity;
  yearBucket.set(type, current);
  buckets.set(year, yearBucket);
}

export function buildReplayExtremeWeather(
  payload: WeatherReplayPayload | null,
  cityName: string,
): ExtremeWeather[] {
  const records = payload?.cities.find((item) => item.city === cityName)?.records ?? [];
  const buckets = new Map<number, Map<string, { count: number; severity: number }>>();

  records.forEach((record, index) => {
    const year = Number(record.date.slice(0, 4));
    if (record.heatwave) {
      addEvent(buckets, year, '高温', Math.min(10, Math.max(1, (record.maxTemp - 35) / 1.5 + 5)));
    }
    if (record.coldwave) {
      addEvent(buckets, year, '寒潮', Math.min(10, Math.max(1, (8 - record.minTemp) / 2)));
    }
    if (record.precipitation >= 50) {
      addEvent(buckets, year, '暴雨', Math.min(10, record.precipitation / 20));
    }
    if (record.precipitation >= 10 && record.avgTemp <= 0) {
      addEvent(buckets, year, '暴雪', Math.min(10, record.precipitation / 5));
    }

    // A seven-day hot and nearly rainless window is reported as a drought proxy.
    // It is a model identification rule, not an official drought bulletin.
    if (index >= 6) {
      const window = records.slice(index - 6, index + 1);
      const dryDays = window.reduce((sum, item) => sum + item.precipitation, 0);
      const hotDays = window.filter((item) => item.maxTemp >= 30).length;
      if (dryDays <= 1 && hotDays >= 5) {
        addEvent(buckets, year, '干旱', Math.min(10, 5 + hotDays / 2));
      }
    }
  });

  const types = ['暴雨', '高温', '寒潮', '台风', '暴雪', '干旱'];
  return [...buckets.entries()].sort(([a], [b]) => a - b).flatMap(([year, entries]) => (
    types.map((type) => {
      const item = entries.get(type);
      return {
        type,
        city: cityName,
        year,
        count: item?.count ?? 0,
        severity: item ? round(item.severity / item.count) : 0,
      };
    })
  ));
}
