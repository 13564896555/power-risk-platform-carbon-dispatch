import { useMemo, useState } from 'react';
import DataPanel from '../components/common/DataPanel';
import StatCard from '../components/common/StatCard';
import { useReplayData } from '../hooks/useReplayData';
import { useDataFetch } from '../hooks/useDataFetch';
import { MODEL_EVALUATION_URL, findProvinceUncertainty, type ModelEvaluation } from '../services/modelEvaluation';
import type { ReplayDay } from '../services/replayData';

const scenarioTemplates = [
  { id: 'baseline', name: '基准运行', note: '两年回放基线', delta: 0, shift: 0, reserve: 12 },
  { id: 'balanced', name: '低碳平衡', note: '在回放基线上提升新能源消纳', delta: 4, shift: 8, reserve: 15 },
  { id: 'extreme', name: '极端高温', note: '保供优先并保留安全裕度', delta: 2, shift: 4, reserve: 20 },
] as const;

const hourlyLoad = [62, 58, 55, 53, 52, 55, 66, 78, 84, 88, 90, 92, 89, 87, 86, 88, 94, 100, 98, 91, 84, 78, 70, 65];
const THERMAL_EMISSION_FACTOR = 0.82;
const SHIFTABLE_LOAD_RENEWABLE_CAPTURE = 0.10;

interface ReplaySummary {
  loadMWh: number;
  renewableMWh: number;
  thermalMWh: number;
  riskHours: number;
  totalHours: number;
  renewableShare: number;
}

function summarizeReplay(rows: ReplayDay[], cityCount = 16): ReplaySummary {
  const loadMWh = rows.reduce((sum, row) => sum + row.loadMWh, 0);
  const renewableMWh = rows.reduce((sum, row) => sum + row.solarMWh + row.windMWh, 0);
  return {
    loadMWh,
    renewableMWh,
    thermalMWh: rows.reduce((sum, row) => sum + row.thermalMWh, 0),
    riskHours: rows.reduce((sum, row) => sum + row.riskHours, 0),
    totalHours: rows.length * 24 * cityCount,
    renewableShare: loadMWh > 0 ? renewableMWh / loadMWh * 100 : 12.7,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function calculateDispatch(summary: ReplaySummary, renewableDelta: number, shift: number, reserve: number) {
  const addedRenewableMWh = summary.loadMWh * renewableDelta / 100;
  const shiftedRenewableMWh = summary.loadMWh * shift / 100 * SHIFTABLE_LOAD_RENEWABLE_CAPTURE;
  const cleanEnergy = Math.min(summary.loadMWh, summary.renewableMWh + addedRenewableMWh + shiftedRenewableMWh);
  const thermalDisplacement = Math.max(0, cleanEnergy - summary.renewableMWh);
  const thermalMWh = Math.max(0, summary.thermalMWh - thermalDisplacement);
  const renewable = summary.loadMWh > 0 ? cleanEnergy / summary.loadMWh * 100 : 0;
  const carbon = summary.loadMWh > 0 ? thermalMWh * THERMAL_EMISSION_FACTOR / summary.loadMWh : 0;
  const reduction = thermalDisplacement * THERMAL_EMISSION_FACTOR;
  const peakReduction = Math.min(25, shift * 0.65 + renewableDelta * 0.12);
  const baselineRiskRate = summary.riskHours / Math.max(summary.totalHours, 1);
  const riskFactor = clamp(1 - renewableDelta * 0.018 - shift * 0.012 - Math.max(0, reserve - 12) * 0.03, 0.25, 1);
  const residualRiskRate = baselineRiskRate * riskFactor;
  const resilience = clamp((1 - residualRiskRate) * 100 + reserve * 0.15, 0, 99);
  const cost = 0.78 + renewableDelta * 0.016 + shift * 0.012 + reserve * 0.006;
  return { renewable, carbon, reduction, peakReduction, cost, resilience, thermalMWh, residualRiskRate };
}

export default function CarbonDispatchPage() {
  const { data: replayData } = useReplayData();
  const { data: modelEvaluation } = useDataFetch<ModelEvaluation>(MODEL_EVALUATION_URL);
  const replaySummary = useMemo(() => summarizeReplay(
    replayData?.provinceDaily.filter((row) => row.date.startsWith('2025-')) ?? [],
  ), [replayData]);
  const replayBaseline = replaySummary.renewableShare;
  const scenarios = useMemo(() => scenarioTemplates.map((item) => ({
    ...item,
    renewable: Math.round((replayBaseline + item.delta) * 10) / 10,
  })), [replayBaseline]);
  const [scenarioId, setScenarioId] = useState<string>('balanced');
  const [shift, setShift] = useState(8);
  const [reserve, setReserve] = useState(15);
  const scenario = scenarios.find((item) => item.id === scenarioId) ?? scenarios[1];

  const result = useMemo(() => calculateDispatch(replaySummary, scenario.delta, shift, reserve), [replaySummary, scenario, shift, reserve]);
  const baseline = useMemo(() => calculateDispatch(replaySummary, 0, 0, 12), [replaySummary]);
  const uncertainty = findProvinceUncertainty(modelEvaluation, 2025);
  const resilienceStatus = result.resilience >= 80 ? '满足' : '需强化';

  const downloadResult = () => {
    const rows = [
      ['指标', '方案结果', '单位'],
      ['情景', scenario.name, ''],
      ['新能源消纳率', result.renewable.toFixed(2), '%'],
      ['等效碳排放因子', result.carbon.toFixed(3), 'tCO₂/MWh'],
      ['年减排潜力', result.reduction.toFixed(0), 'tCO₂'],
      ['削峰幅度', result.peakReduction.toFixed(2), '%'],
      ['综合成本', result.cost.toFixed(3), '元/kWh'],
      ['供电韧性评分', result.resilience.toFixed(1), '/100'],
    ];
    const csv = rows.map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `低碳调度方案-${scenario.name}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, height: '100%', overflow: 'auto', paddingRight: 4 }}>
      <div className="carbon-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end' }}>
        <div>
          <div style={{ color: 'var(--accent-cyan)', fontSize: 10, letterSpacing: 2, marginBottom: 4 }}>DECISION MODULE · CARBON-AWARE DISPATCH</div>
          <h1 style={{ fontSize: 22, letterSpacing: 2 }}>低碳调度决策沙盘</h1>
          <p style={{ color: 'var(--text-secondary)', marginTop: 4 }}>把风险识别转化为可执行的节能减排方案，支持参数调整、结果解释和答辩演示。</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button onClick={downloadResult} style={{ border: '1px solid var(--accent-cyan)', color: 'var(--accent-cyan)', background: 'rgba(14,246,190,0.06)', padding: '8px 12px', cursor: 'pointer', fontSize: 11 }}>导出方案 CSV</button>
          <button onClick={() => window.open('/model-card.json', '_blank', 'noopener,noreferrer')} style={{ border: '1px solid var(--border-color)', color: 'var(--text-secondary)', background: 'transparent', padding: '8px 12px', cursor: 'pointer', fontSize: 11 }}>查看模型卡</button>
          <div style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>MODEL v1.9 · 回放校准</div>
        </div>
      </div>

      <div className="carbon-metrics" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
        <DataPanel accent="cyan"><StatCard label="新能源消纳率" value={`${result.renewable.toFixed(1)}%`} trend="up" /></DataPanel>
        <DataPanel accent="cyan"><StatCard label="等效碳排放因子" value={result.carbon.toFixed(3)} unit="tCO₂/MWh" trend="down" /></DataPanel>
        <DataPanel accent="amber"><StatCard label="年减排潜力" value={`${(result.reduction / 10000).toFixed(2)}万`} unit="tCO₂" trend="up" /></DataPanel>
        <DataPanel accent="amber"><StatCard label="供电韧性评分" value={result.resilience.toFixed(0)} unit="/100" trend="stable" alert={result.resilience < 80} /></DataPanel>
      </div>

      <div className="carbon-workbench" style={{ display: 'grid', gridTemplateColumns: '0.9fr 1.1fr', gap: 16 }}>
        <DataPanel title="情景选择" accent="cyan">
          <div style={{ display: 'grid', gap: 10 }}>
            {scenarios.map((item) => (
              <button type="button" key={item.id} aria-pressed={scenarioId === item.id} onClick={() => { setScenarioId(item.id); setShift(item.shift); setReserve(item.reserve); }} style={{ textAlign: 'left', padding: '14px 16px', cursor: 'pointer', color: 'var(--text-primary)', background: scenarioId === item.id ? 'rgba(14,246,190,0.08)' : 'rgba(255,255,255,0.02)', border: `1px solid ${scenarioId === item.id ? 'var(--accent-cyan)' : 'var(--border-color)'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}><span>{item.name}</span><span style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>{item.renewable}% RE</span></div>
                <div style={{ color: 'var(--text-dim)', fontSize: 11, marginTop: 4 }}>{item.note} · 备用容量 {item.reserve}%</div>
              </button>
            ))}
          </div>
          <div style={{ marginTop: 18, borderTop: '1px solid var(--border-color)', paddingTop: 14 }}>
            <label style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: 12 }}>可转移负荷比例 <strong style={{ color: 'var(--accent-amber)' }}>{shift}%</strong></label>
            <input aria-label="可转移负荷比例" type="range" min="0" max="20" value={shift} onChange={(e) => setShift(Number(e.target.value))} style={{ width: '100%', accentColor: 'var(--accent-amber)', margin: '12px 0 18px' }} />
            <label style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: 12 }}>安全备用率 <strong style={{ color: 'var(--accent-amber)' }}>{reserve}%</strong></label>
            <input aria-label="安全备用率" type="range" min="8" max="25" value={reserve} onChange={(e) => setReserve(Number(e.target.value))} style={{ width: '100%', accentColor: 'var(--accent-amber)', marginTop: 12 }} />
          </div>
        </DataPanel>

        <DataPanel title="24小时净负荷与调度结果" accent="amber">
          <div style={{ display: 'flex', alignItems: 'end', gap: 5, height: 205, padding: '12px 4px 0' }}>
            {hourlyLoad.map((load, hour) => {
              const clean = load * (result.renewable / 100) * (0.7 + 0.3 * Math.sin((hour - 6) * Math.PI / 12) ** 2);
              const height = Math.max(12, (load / 100) * 160);
              const cleanHeight = Math.max(4, (clean / 100) * 160);
              return <div key={hour} style={{ flex: 1, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'end', gap: 2 }} title={`${hour}:00 负荷 ${load}，新能源 ${clean.toFixed(0)}`}><div style={{ height: cleanHeight, background: 'var(--accent-cyan)', opacity: 0.8 }} /><div style={{ height: height - cleanHeight, background: hour >= 17 && hour <= 20 ? 'var(--accent-amber)' : 'rgba(240,165,0,0.32)' }} /><span style={{ color: 'var(--text-dim)', fontSize: 8, textAlign: 'center' }}>{hour % 3 === 0 ? `${hour}` : ''}</span></div>;
            })}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-dim)', fontSize: 10, marginTop: 8 }}><span>新能源出力</span><span style={{ color: 'var(--accent-amber)' }}>净负荷</span><span>峰段 17:00–20:00</span></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginTop: 18 }}>
            <div style={{ padding: 10, background: 'rgba(14,246,190,0.06)', border: '1px solid rgba(14,246,190,0.18)' }}><div style={{ color: 'var(--text-dim)', fontSize: 10 }}>削峰幅度</div><strong style={{ color: 'var(--accent-cyan)', fontSize: 18 }}>{result.peakReduction.toFixed(1)}%</strong></div>
            <div style={{ padding: 10, background: 'rgba(240,165,0,0.06)', border: '1px solid rgba(240,165,0,0.18)' }}><div style={{ color: 'var(--text-dim)', fontSize: 10 }}>综合成本</div><strong style={{ color: 'var(--accent-amber)', fontSize: 18 }}>{result.cost.toFixed(2)}<small style={{ fontSize: 10 }}> 元/kWh</small></strong></div>
            <div style={{ padding: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-color)' }}><div style={{ color: 'var(--text-dim)', fontSize: 10 }}>风险约束</div><strong style={{ color: resilienceStatus === '满足' ? 'var(--accent-cyan)' : 'var(--accent-red)', fontSize: 18 }}>{resilienceStatus}</strong></div>
          </div>
        </DataPanel>
      </div>

      <DataPanel title="方案解释 · 可直接用于答辩" accent="cyan">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16, color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.8 }}>
          <div><strong style={{ color: 'var(--accent-cyan)' }}>① 先保供，再降碳</strong><p>备用率作为硬约束，若回放韧性评分低于 80，页面会明确标注需强化，优先提示扩容或跨区支援。</p></div>
          <div><strong style={{ color: 'var(--accent-cyan)' }}>② 负荷侧协同</strong><p>将可转移负荷从晚高峰移动到新能源高出力时段，降低火电顶峰和线路重载。</p></div>
          <div><strong style={{ color: 'var(--accent-cyan)' }}>③ 结果可验证</strong><p>减排量按碳排放因子与年利用小时计算，所有参数可调、过程可追溯。</p></div>
        </div>
      </DataPanel>

      <DataPanel title="回放波动范围 · 2025" accent="blue">
        {uncertainty ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, color: 'var(--text-secondary)', fontSize: 11 }}>
            <div><div style={{ color: 'var(--text-dim)' }}>新能源占比</div><strong style={{ color: 'var(--accent-cyan)' }}>{uncertainty.renewableShare.mean.toFixed(1)}%</strong><div>P05–P95 {uncertainty.renewableShare.p05.toFixed(1)}–{uncertainty.renewableShare.p95.toFixed(1)}%</div></div>
            <div><div style={{ color: 'var(--text-dim)' }}>日均缺口小时</div><strong style={{ color: 'var(--accent-amber)' }}>{uncertainty.shortageHoursPerDay.mean.toFixed(1)} h</strong><div>P05–P95 {uncertainty.shortageHoursPerDay.p05.toFixed(1)}–{uncertainty.shortageHoursPerDay.p95.toFixed(1)} h</div></div>
            <div><div style={{ color: 'var(--text-dim)' }}>日均负缺口</div><strong style={{ color: 'var(--accent-amber)' }}>{uncertainty.dailyShortageGapMW.mean.toFixed(0)} MW</strong><div>P05–P95 {uncertainty.dailyShortageGapMW.p05.toFixed(0)}–{uncertainty.dailyShortageGapMW.p95.toFixed(0)} MW</div></div>
          </div>
        ) : (
          <div style={{ color: 'var(--text-dim)', fontSize: 11 }}>正在加载经验波动范围...</div>
        )}
        <div style={{ color: 'var(--text-dim)', fontSize: 10, marginTop: 8 }}>方案结果以 2025 年逐日回放为基线，P05—P95 为经验区间，不能替代实时调度预测。</div>
      </DataPanel>

      <DataPanel title="方案对比与模型口径" accent="amber">
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr style={{ color: 'var(--text-dim)', textAlign: 'left' }}>{['指标', '基准运行', '当前方案', '变化'].map((label) => <th key={label} style={{ padding: '8px 10px', borderBottom: '1px solid var(--border-color)' }}>{label}</th>)}</tr></thead>
            <tbody>{[
              ['新能源消纳率', `${baseline.renewable.toFixed(1)}%`, `${result.renewable.toFixed(1)}%`, `+${(result.renewable - baseline.renewable).toFixed(1)}%`],
              ['等效碳排放因子', `${baseline.carbon.toFixed(3)}`, `${result.carbon.toFixed(3)}`, `${(result.carbon - baseline.carbon).toFixed(3)}`],
              ['削峰幅度', `${baseline.peakReduction.toFixed(1)}%`, `${result.peakReduction.toFixed(1)}%`, `+${(result.peakReduction - baseline.peakReduction).toFixed(1)}%`],
              ['供电韧性评分', `${baseline.resilience.toFixed(1)}`, `${result.resilience.toFixed(1)}`, `+${(result.resilience - baseline.resilience).toFixed(1)}`],
            ].map((row) => <tr key={row[0]}>{row.map((cell, index) => <td key={`${row[0]}-${index}`} style={{ padding: '8px 10px', borderBottom: '1px solid rgba(26,38,64,0.7)', color: index === 3 ? 'var(--accent-cyan)' : 'var(--text-secondary)', fontFamily: index > 0 ? 'var(--font-mono)' : 'inherit' }}>{cell}</td>)}</tr>)}</tbody>
          </table>
        </div>
        <div className="carbon-formula" style={{ marginTop: 14, padding: '12px 14px', background: 'rgba(240,165,0,0.05)', borderLeft: '2px solid var(--accent-amber)', color: 'var(--text-secondary)', fontSize: 11, lineHeight: 1.8 }}>
          <strong style={{ color: 'var(--accent-amber)' }}>模型口径：</strong>基准新能源消纳率取 2025 年逐日回放的能源加权均值（当前 {replayBaseline.toFixed(1)}%）。新增消纳量和移峰负荷会置换等量火电电量，火电排放因子取 {THERMAL_EMISSION_FACTOR.toFixed(2)} tCO₂/MWh。移峰负荷按 10% 转化为可被新能源吸收的电量，成本和韧性为方案比较代理指标。备用率是安全约束，低碳收益必须结合回放波动范围解释。
        </div>
      </DataPanel>
    </div>
  );
}
