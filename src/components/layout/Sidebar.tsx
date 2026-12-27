import { NavLink, useLocation } from 'react-router-dom';


const navItems = [
  { path: '/',            label: '总览仪表盘',     marker: '01', coord: 'N31° E117°' },
  { path: '/factors',     label: '保供影响因素',   marker: '02', coord: 'FACTOR-ANALYSIS' },
  { path: '/longterm',    label: '中长期风险分析', marker: '03', coord: '2024-2025回放' },
  { path: '/shortterm',   label: '短期风险预警',   marker: '04', coord: 'WEEKLY-FORECAST' },
  { path: '/carbon',      label: '低碳调度决策',   marker: '05', coord: 'CARBON-DISPATCH' },
];


export default function Sidebar() {
  const location = useLocation();


  return (
    <aside style={{
      width: 'var(--sidebar-width)',
      height: '100%',
      background: 'var(--bg-sidebar)',
      borderRight: '1px solid var(--border-color)',
      display: 'flex',
      flexDirection: 'column',
      flexShrink: 0,
      position: 'relative',
    }}>
      {/* Right edge accent glow */}
      <div style={{
        position: 'absolute', right: -1, top: 0, bottom: 0, width: 1,
        background: 'linear-gradient(180deg, transparent 0%, var(--accent-amber) 20%, var(--accent-amber) 80%, transparent 100%)',
        opacity: 0.25,
      }} />


      {/* === LOGO ZONE === */}
      <div style={{
        padding: '22px 20px 18px',
        borderBottom: '1px solid var(--border-color)',
        position: 'relative',
