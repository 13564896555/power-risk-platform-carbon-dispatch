import { useState, useMemo } from 'react';
import DataPanel from '../components/common/DataPanel';
import AnhuiRiskMap from '../components/map/AnhuiRiskMap';
import MapLegend from '../components/map/MapLegend';
import SupplyDemandPanel from '../components/panels/SupplyDemandPanel';
import { RISK_COLORS, RISK_LABELS } from '../types';
import { useReplayData } from '../hooks/useReplayData';
import { availableYears, buildWeeklyRisks } from '../services/replayData';

const rightPanelAccent = 'rgba(240, 165, 0, 0.5)';

export default function ShortTermRiskPage() {
  const { data: replayData, loading, error } = useReplayData();
  const years = useMemo(() => availableYears(replayData), [replayData]);
  const [selectedYear, setSelectedYear] = useState(2025);
  const activeYear = years.includes(selectedYear) ? selectedYear : (years.at(-1) ?? selectedYear);
  const replayRisks = useMemo(
    () => replayData ? buildWeeklyRisks(replayData.cities, activeYear) : [],
    [replayData, activeYear],
  );
  const weeks = useMemo(() => [...new Set(replayRisks.map((d) => d.weekStart))].sort(), [replayRisks]);
  const [selectedWeek, setSelectedWeek] = useState('');
  const activeWeek = weeks.includes(selectedWeek) ? selectedWeek : (weeks.at(-1) ?? '');
  const [selectedCity, setSelectedCity] = useState('合肥市');

  const weekData = useMemo(() =>
    replayRisks.filter((d) => d.weekStart === activeWeek).map((d) => ({
      name: d.city,
      riskScore: d.riskScore,
      riskLevel: d.riskLevel,
    })),
  [replayRisks, activeWeek]);

  const alerts = useMemo(() =>
    replayRisks
      .filter((d) => d.weekStart === activeWeek && (d.riskLevel === 'critical' || d.riskLevel === 'high'))
      .sort((a, b) => b.riskScore - a.riskScore),
  [replayRisks, activeWeek]);

  if (loading) {
    return <DataPanel title="安徽省短期供需风险预警地图" accent="amber"><div style={{ padding: 30, color: 'var(--text-dim)', textAlign: 'center' }}>正在加载两年供需回放...</div></DataPanel>;
  }
  if (error || !replayData) {
    return <DataPanel title="安徽省短期供需风险预警地图" accent="amber"><div style={{ padding: 30, color: 'var(--accent-red)', textAlign: 'center' }}>两年回放数据加载失败：{error ?? '暂无数据'}</div></DataPanel>;
  }

  return (
    <div style={{ display: 'flex', gap: 20, height: '100%' }}>
      {/* Left: Map */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <DataPanel title="安徽省短期供需风险预警地图 · 两年回放" accent="amber" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexShrink: 0 }}>
            <MapLegend />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--text-dim)', letterSpacing: 0.5 }}>回放年份</span>
              <select
                value={activeYear}
                onChange={(e) => { setSelectedYear(Number(e.target.value)); setSelectedWeek(''); }}
                style={{ background: 'var(--bg-panel)', border: '1px solid var(--border-color)', color: 'var(--accent-amber)', padding: '4px 8px', fontSize: 13, fontFamily: 'var(--font-mono)', cursor: 'pointer', outline: 'none', borderRadius: 1 }}
              >
                {years.map((year) => <option key={year} value={year}>{year}年</option>)}
              </select>
              <span style={{ fontSize: 11, color: 'var(--text-dim)', letterSpacing: 0.5 }}>预警周</span>
              <select
                value={activeWeek}
                onChange={(e) => setSelectedWeek(e.target.value)}
                style={{
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--accent-amber)',
                  padding: '4px 28px 4px 10px',
                  fontSize: 13,
                  fontFamily: 'var(--font-mono)',
                  cursor: 'pointer',
                  outline: 'none',
                  borderRadius: 1,
                }}
              >
                {weeks.map((w) => (
                  <option key={w} value={w}>周 {w}</option>
                ))}
              </select>
            </div>
          </div>
          <AnhuiRiskMap
            data={weekData}
            onCityClick={(city) => setSelectedCity(city.name)}
          />
        </DataPanel>
      </div>

      {/* Right: Details */}
      <div style={{
        width: 520, height: '100%', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-panel)', border: '1px solid var(--border-color)',
        position: 'relative',
      }}>
        {/* Corners */}
        <span style={{ position: 'absolute', top: -1, left: -1, width: 12, height: 12, borderTop: `2px solid ${rightPanelAccent}`, borderLeft: `2px solid ${rightPanelAccent}`, pointerEvents: 'none' }} />
        <span style={{ position: 'absolute', top: -1, right: -1, width: 12, height: 12, borderTop: `2px solid ${rightPanelAccent}`, borderRight: `2px solid ${rightPanelAccent}`, pointerEvents: 'none' }} />
        <span style={{ position: 'absolute', bottom: -1, left: -1, width: 12, height: 12, borderBottom: `2px solid ${rightPanelAccent}`, borderLeft: `2px solid ${rightPanelAccent}`, pointerEvents: 'none' }} />
        <span style={{ position: 'absolute', bottom: -1, right: -1, width: 12, height: 12, borderBottom: `2px solid ${rightPanelAccent}`, borderRight: `2px solid ${rightPanelAccent}`, pointerEvents: 'none' }} />
        {/* Top glow */}
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, height: 1,
          background: `linear-gradient(90deg, transparent, ${rightPanelAccent}, transparent)`,
          opacity: 0.5,
        }} />

        <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 20, padding: 16 }}>
          <SupplyDemandPanel cityName={selectedCity} />

          <DataPanel title="⚠ 高风险预警列表" accent="amber">
            <div style={{ maxHeight: 200, overflow: 'auto' }}>
              {alerts.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--accent-cyan)', textAlign: 'center', padding: 20 }}>
                  本周无高风险预警
                </div>
              ) : (
                alerts.map((a) => (
                  <div
                    key={a.city}
                    onClick={() => setSelectedCity(a.city)}
                    style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                      padding: '8px 10px', cursor: 'pointer',
                      background: a.city === selectedCity ? 'rgba(240, 165, 0, 0.06)' : 'transparent',
                      borderLeft: a.city === selectedCity ? '2px solid var(--accent-amber)' : '2px solid transparent',
                      marginBottom: 4, transition: 'background 0.15s',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>{a.city}</div>
                      <div style={{ fontSize: 10, color: 'var(--text-dim)' }}>{a.weekStart}</div>
                    </div>
                    <span style={{
                      fontSize: 11, fontWeight: 600,
                      color: RISK_COLORS[a.riskLevel],
                    }}>
                      {RISK_LABELS[a.riskLevel]}
                    </span>
                  </div>
                ))
              )}
            </div>
          </DataPanel>
        </div>
      </div>
    </div>
  );
}
