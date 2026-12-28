import { useState, useMemo } from 'react';
import type { WeatherData, NewEnergyCapacity } from '../types';
import DataPanel from '../components/common/DataPanel';
import AnhuiRiskMap from '../components/map/AnhuiRiskMap';
import StructureChart from '../components/charts/StructureChart';
import FrequencyChart from '../components/charts/FrequencyChart';
import WeatherChart from '../components/charts/WeatherChart';
import FactorRadar from '../components/charts/FactorRadar';
import TenDayWeatherPanel from '../components/charts/TenDayWeatherPanel';
import { ANHUI_CITIES } from '../utils/constants';
import {
  generatePowerStructure, generateLoadStructure,
  generateFactorAnalysis, getCityFactorScore, getCityFactorLevel,
} from '../utils/deterministicModelData';
import { useWeather } from '../hooks/useWeather';
import { useDataFetch } from '../hooks/useDataFetch';
import { useReplayData } from '../hooks/useReplayData';
import { availableYears, buildReplayYearRisks } from '../services/replayData';
import {
  WEATHER_REPLAY_URL, buildMonthlyWeatherHistory, buildReplayExtremeWeather,
  type WeatherReplayPayload,
} from '../services/weatherReplay';
import {
  MODEL_EVALUATION_URL, findCityEvaluation,
  type ModelEvaluation,
} from '../services/modelEvaluation';

function toWeatherData(city: string, curr: NonNullable<ReturnType<typeof useWeather>['current']>): WeatherData {
  return {
    city,
    temperature: curr.temp,
    humidity: curr.humidity,
    windSpeed: curr.windSpeed,
    precipitation: curr.precip,
    condition: curr.text,
    updateTime: curr.updateTime,
  };
}

// Corner decor for plain containers
const cornerStyle: React.CSSProperties = {
  position: 'absolute', width: 12, height: 12, pointerEvents: 'none',
};
function renderCorners(c: string) {
  return <>
    <span style={{ ...cornerStyle, top: -1, left: -1, borderTop: `2px solid ${c}`, borderLeft: `2px solid ${c}` }} />
    <span style={{ ...cornerStyle, top: -1, right: -1, borderTop: `2px solid ${c}`, borderRight: `2px solid ${c}` }} />
    <span style={{ ...cornerStyle, bottom: -1, left: -1, borderBottom: `2px solid ${c}`, borderLeft: `2px solid ${c}` }} />
    <span style={{ ...cornerStyle, bottom: -1, right: -1, borderBottom: `2px solid ${c}`, borderRight: `2px solid ${c}` }} />
  </>;
}

export default function FactorsPage() {
  const [selectedCity, setSelectedCity] = useState('合肥市');
  const [tab, setTab] = useState<'weather' | 'power'>('weather');
  const { data: replayData } = useReplayData();
  const replayYears = useMemo(() => availableYears(replayData), [replayData]);
  const replayYear = replayYears.at(-1) ?? 2025;
  const replayRisks = useMemo(
    () => replayData ? buildReplayYearRisks(replayData.cities, replayYear) : [],
    [replayData, replayYear],
  );
  const {
    current: realWeather,
    history: realHistory,
    loading: weatherLoading,
    error: weatherError,
  } = useWeather(selectedCity);

  const { data: weatherReplay, loading: weatherReplayLoading } = useDataFetch<WeatherReplayPayload>(WEATHER_REPLAY_URL);
  const { data: modelEvaluation, loading: modelEvaluationLoading } = useDataFetch<ModelEvaluation>(MODEL_EVALUATION_URL);

  const mapData = useMemo(() => ANHUI_CITIES.map((city) => {
    const replayRisk = replayRisks.find((risk) => risk.city === city);
    return {
      name: city,
      riskScore: replayRisk?.riskScore ?? getCityFactorScore(city),
      riskLevel: replayRisk?.riskLevel ?? getCityFactorLevel(city),
    };
  }), [replayRisks]);

  const pieData = useMemo<NewEnergyCapacity[]>(() => ANHUI_CITIES.map((city) => {
    const capacity = replayData?.cities.find((item) => item.city === city)?.capacity;
    return {
      city,
      existing: capacity ? capacity.pvMW + capacity.windMW : 0,
      underConstruction: 0,
    };
  }), [replayData]);

  const weatherCurrent = useMemo<WeatherData | null>(() => {
    if (realWeather) return toWeatherData(selectedCity, realWeather);
    const cityArchive = weatherReplay?.cities.find((item) => item.city === selectedCity);
    const latest = cityArchive?.records.at(-1);
    if (latest) {
      return {
        city: selectedCity,
        temperature: Math.round(latest.avgTemp * 10) / 10,
        humidity: null,
        windSpeed: Math.round(latest.avgWindSpeed * 3.6 * 10) / 10,
        precipitation: latest.precipitation,
        condition: 'ERA5归档回放',
        updateTime: `${latest.date}（归档）`,
      };
    }
    return null;
  }, [realWeather, selectedCity, weatherReplay]);

  const historicalWeather = useMemo(
    () => buildMonthlyWeatherHistory(weatherReplay, selectedCity),
    [weatherReplay, selectedCity],
  );
  const extremeWeather = useMemo(
    () => buildReplayExtremeWeather(weatherReplay, selectedCity),
    [weatherReplay, selectedCity],
  );

  const powerStructure = useMemo(() => {
    const capacity = replayData?.cities.find((item) => item.city === selectedCity)?.capacity;
    if (!capacity) return generatePowerStructure(selectedCity);
    const thermal = Math.round(capacity.thermalMW);
    const wind = Math.round(capacity.windMW);
    const solar = Math.round(capacity.pvMW);
    return { city: selectedCity, thermal, hydro: 0, wind, solar, nuclear: 0, total: thermal + wind + solar };
  }, [replayData, selectedCity]);
  const loadStructure = useMemo(() => {
    const baseLoad = replayData?.cities.find((item) => item.city === selectedCity)?.capacity.baseLoadMW;
    if (!baseLoad) return generateLoadStructure(selectedCity);
    const industrial = Math.round(baseLoad * 0.52);
    const residential = Math.round(baseLoad * 0.22);
    const commercial = Math.round(baseLoad * 0.18);
    const agricultural = Math.max(0, Math.round(baseLoad - industrial - residential - commercial));
    return { city: selectedCity, industrial, residential, commercial, agricultural, total: industrial + residential + commercial + agricultural };
  }, [replayData, selectedCity]);
  const calibratedFactors = useMemo(
    () => findCityEvaluation(modelEvaluation, selectedCity)?.factors ?? null,
    [modelEvaluation, selectedCity],
  );
  const factorAnalysis = useMemo(
    () => calibratedFactors ?? generateFactorAnalysis(selectedCity),
    [calibratedFactors, selectedCity],
  );
  const factorSampleDays = findCityEvaluation(modelEvaluation, selectedCity)?.sampleDays ?? 0;
  const cityUncertainty = modelEvaluation?.uncertainty.cities.find((item) => item.city === selectedCity)?.years.at(-1) ?? null;

  return (
    <div style={{ display: 'flex', gap: 20, height: '100%' }}>
      {/* Left: Map */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <DataPanel title="安徽省保供影响因素分布" accent="cyan" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <AnhuiRiskMap
            data={mapData}
            onCityClick={(city) => setSelectedCity(city.name)}
            neutral
            pieData={pieData}
          />
        </DataPanel>
      </div>

      {/* Right: City detail */}
      <div style={{
        width: 520, height: '100%', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-panel)', border: '1px solid var(--border-color)',
        position: 'relative',
      }}>
        {renderCorners('rgba(240, 165, 0, 0.5)')}
        {/* Top glow bar */}
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, height: 1,
          background: 'linear-gradient(90deg, transparent, rgba(240, 165, 0, 0.5), transparent)',
          opacity: 0.5,
        }} />

        <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
          {/* City header */}
          <div style={{
            padding: '8px 0',
            borderBottom: '2px solid var(--border-color)',
            display: 'flex', alignItems: 'baseline', gap: 10,
          }}>
            <span style={{
              fontSize: 18, fontWeight: 700,
              color: 'var(--accent-amber)',
              letterSpacing: 1,
              textShadow: '0 0 12px rgba(240, 165, 0, 0.2)',
            }}>
              {selectedCity}
            </span>
            <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>保供影响因素分析</span>
          </div>

          {/* Tab buttons */}
          <div style={{ display: 'flex', gap: 0, borderBottom: '1px solid var(--border-color)' }}>
            {(['weather', 'power'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                style={{
                  flex: 1, padding: '8px 0', cursor: 'pointer',
                  fontSize: 13, fontWeight: tab === t ? 700 : 400,
                  background: tab === t ? 'rgba(240,165,0,0.08)' : 'transparent',
                  border: 'none',
                  borderBottom: tab === t ? '2px solid var(--accent-amber)' : '2px solid transparent',
                  color: tab === t ? 'var(--accent-amber)' : 'var(--text-dim)',
                  transition: 'all 0.25s',
                  letterSpacing: 1,
                  fontFamily: 'inherit',
                }}
              >
                {t === 'weather' ? '☀ 天气数据' : '⚡ 电源与负荷结构'}
              </button>
            ))}
          </div>

          {tab === 'weather' && (
            <>
              {/* Current weather */}
              <DataPanel title="当前天气数据" accent="cyan">
                {weatherLoading && !weatherCurrent && (
                  <div style={{ color: 'var(--text-dim)', fontSize: 12, textAlign: 'center', padding: 20 }}>
                    正在获取天气数据...
                  </div>
                )}
                {weatherError && weatherCurrent && (
                  <div style={{ color: 'var(--accent-amber)', fontSize: 10, textAlign: 'right', marginBottom: 8 }}>
                    实时天气接口暂不可用，当前展示 ERA5 归档回放 · {weatherError}
                  </div>
                )}
                {weatherError && !weatherCurrent && (
                  <div style={{ color: 'var(--accent-red)', fontSize: 11, textAlign: 'center', padding: 20 }}>
                    {weatherError}
                  </div>
                )}
                {weatherCurrent && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 24px', fontSize: 12, color: 'var(--text-secondary)' }}>
                    <div>温度<span style={{ float: 'right', color: 'var(--accent-amber)', fontWeight: 600 }}>{weatherCurrent.temperature}°C</span></div>
                    <div>湿度<span style={{ float: 'right', color: '#3b82f6', fontWeight: 600 }}>{weatherCurrent.humidity == null ? '—' : `${weatherCurrent.humidity}%`}</span></div>
                    <div>风速<span style={{ float: 'right', color: '#0ef6be', fontWeight: 600 }}>{weatherCurrent.windSpeed} km/h</span></div>
                    <div>降水<span style={{ float: 'right', color: '#3b82f6', fontWeight: 600 }}>{weatherCurrent.precipitation} mm</span></div>
                    <div style={{ gridColumn: '1 / -1', color: 'var(--text-dim)', fontSize: 10, textAlign: 'right', marginTop: 4 }}>
                      {weatherCurrent.condition} · 更新于 {weatherCurrent.updateTime}
                    </div>
                  </div>
                )}
              </DataPanel>

              {/* 10-day weather detail */}
              {realHistory && realHistory.length > 0 && (
                <DataPanel title={`过去${realHistory.length}天天气详情 · ${selectedCity}`} accent="cyan">
                  <TenDayWeatherPanel data={realHistory} height={660} />
                </DataPanel>
              )}

              {/* Verified two-year weather replay */}
              <DataPanel title={`ERA5历史天气趋势 · ${selectedCity}`} accent="blue">
                {weatherReplayLoading && !historicalWeather ? (
                  <div style={{ color: 'var(--text-dim)', fontSize: 12, textAlign: 'center', padding: 30 }}>
                    正在加载两年历史天气归档...
                  </div>
                ) : historicalWeather ? (
                  <>
                    <WeatherChart current={weatherCurrent} history={historicalWeather} />
                    <div style={{ color: 'var(--text-dim)', fontSize: 10, textAlign: 'right', marginTop: 6 }}>
                      2024—2025 月度聚合 · Open-Meteo ERA5 · 非气象站逐分钟实测
                    </div>
                  </>
                ) : (
                  <div style={{ color: 'var(--accent-red)', fontSize: 12, textAlign: 'center', padding: 30 }}>
                    历史天气归档加载失败
                  </div>
                )}
              </DataPanel>

              {/* Extreme weather frequency */}
              <DataPanel title="两年极端天气识别 · ERA5" accent="amber">
                <FrequencyChart data={extremeWeather} />
                <div style={{ color: 'var(--text-dim)', fontSize: 10, marginTop: 4 }}>
                  高温、寒潮、暴雨和暴雪按日阈值识别，干旱为连续7日高温少雨代理指标。
                </div>
              </DataPanel>

              {/* Factor radar */}
              <DataPanel title="影响因素权重分析" accent="cyan">
                <FactorRadar factors={factorAnalysis} />
                <div style={{ color: 'var(--text-dim)', fontSize: 10, lineHeight: 1.6, marginTop: 6 }}>
                  {modelEvaluationLoading
                    ? '正在加载经验校准权重...'
                    : calibratedFactors
                      ? `权重来自 ${factorSampleDays} 天 ERA5 与供需回放的经验分位数校准，0.15—0.95 为城市间相对压力，不等同于因果系数。`
                      : '校准文件不可用，当前显示透明的中性回退权重。'}
                </div>
              </DataPanel>

              <DataPanel title="2025 回放不确定性" accent="blue">
                {cityUncertainty ? (
                  <div style={{ display: 'grid', gap: 8, fontSize: 11, color: 'var(--text-secondary)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>新能源占比</span>
                      <strong style={{ color: 'var(--accent-cyan)' }}>{cityUncertainty.renewableShare.mean.toFixed(1)}%（P05–P95 {cityUncertainty.renewableShare.p05.toFixed(1)}–{cityUncertainty.renewableShare.p95.toFixed(1)}%）</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>日均缺口小时</span>
                      <strong style={{ color: 'var(--accent-amber)' }}>{cityUncertainty.shortageHoursPerDay.mean.toFixed(1)}（P05–P95 {cityUncertainty.shortageHoursPerDay.p05.toFixed(1)}–{cityUncertainty.shortageHoursPerDay.p95.toFixed(1)}）</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>日均负缺口</span>
                      <strong style={{ color: 'var(--accent-amber)' }}>{cityUncertainty.dailyShortageGapMW.mean.toFixed(0)} MW（P05–P95 {cityUncertainty.dailyShortageGapMW.p05.toFixed(0)}–{cityUncertainty.dailyShortageGapMW.p95.toFixed(0)}）</strong>
                    </div>
                    <div style={{ color: 'var(--text-dim)', fontSize: 10 }}>
                      731 天经验分布的 5%—95% 区间，用于表达波动范围，不是概率预测承诺。
                    </div>
                  </div>
                ) : (
                  <div style={{ color: 'var(--text-dim)', fontSize: 11 }}>正在加载回放不确定性...</div>
                )}
              </DataPanel>
            </>
          )}

          {tab === 'power' && (
            <>
              <DataPanel title="两年回放电源容量（MW）" accent="amber">
                <StructureChart power={powerStructure} />
              </DataPanel>
              <DataPanel title="负荷结构分布（模型基数）" accent="amber">
                <StructureChart load={loadStructure} />
              </DataPanel>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
