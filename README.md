# 安徽省电力系统供需风险与低碳调度决策平台

面向全国大学生节能减排社会实践与科技竞赛的科技作品。平台以安徽省 16 个地级市为对象，把极端天气风险、供需缺口、新能源消纳和低碳调度统一到一个可演示、可解释、可复现实验系统中。核心风险页面直接读取两年回放结果，交互式调度页面使用同一回放的新能源基线，因素权重和波动区间来自独立离线评估文件。

## 作品定位

平台的核心闭环是“风险识别 → 策略生成 → 效果评估”。在原有总览、影响因素、中长期风险和短期预警模块的基础上，新增“低碳调度决策沙盘”，通过情景切换和参数拖动，实时计算新能源消纳率、等效碳排放因子、削峰幅度、年减排潜力、综合成本和供电韧性评分。

## 竞赛价值

- 科学性：采用确定性风险评分与参数化调度模型，公式和参数可追溯。
- 创新性：将气象风险预警与负荷转移、新能源消纳、碳排放评估组成闭环。
- 可行性：纯前端可运行，现场无需额外服务，适合展板、答辩和评委试用。
- 经济性：用削峰填谷和低碳消纳降低火电顶峰需求，同时输出成本与韧性约束。

## 运行

```bash
pnpm install
pnpm run dev
```

生产构建使用 `pnpm run build`，代码检查使用 `pnpm run lint`。

## 两年数据回放与独立验证

仓库已附带 2024-01-01 至 2025-12-31 的两年逐小时气象回放和模型计算结果，覆盖安徽 16 个地市，每市 17,544 个小时。气象变量来自 Open-Meteo Historical Weather API 显式指定的 ERA5 模型，包含温度、湿度、降水、云量、10m/100m 风速、短波辐射和天气代码。缺失字段会直接中止采集，不会静默填零。

- `data_pipeline/collect_two_years.py` 下载、清洗并运行供需模型
- `public/data/weather-history-two-year.json` 两年每日气象特征
- 影响因素页的历史天气趋势直接读取该归档并按月聚合，不使用占位历史曲线
- `public/data/two-year-supply-demand.json` 两年每日供需、缺口和风险结果
- `public/data/two-year-hourly-supply-demand.csv.gz` 两年逐小时模型结果压缩归档
- `public/data/two-year-hourly-weather.csv.gz` 两年逐小时气象输入压缩归档，可独立复算
- `public/data/two-year-validation.json` 验证指标和年度外样本结果
- `public/data/model-evaluation.json` 经验因素校准、逐日 P05—P95 波动区间和口径说明
- `data_pipeline/checksums.json` 结果文件大小和 SHA-256 校验值
- `validation-dashboard/index.html` 独立验证中心，不进入主平台页面

首页、短期风险、中长期回放和低碳调度页面会读取 `two-year-supply-demand.json`。影响因素页面的城市风险地图、电源容量、因素权重和波动范围优先使用回放结果。未配置和风密钥时，天气卡片会明确切换为 ERA5 归档回放。短期风险页内的 24 小时供需快照单独读取 `supply-demand-all.json`，页面明确标为“运行时快照”，不混入两年外样本验证。

运行数据管道前设置代理（如网络环境需要）：

```bash
python data_pipeline/collect_two_years.py
# 在不联网的情况下重新生成经验校准和不确定性文件
python data_pipeline/derive_model_evaluation.py
```

启动独立验证中心：

```bash
python -m http.server 4174 --directory validation-dashboard
```

验证中心的硬性指标包括数据完整率、供需恒等式误差、光伏和风电边界违规、气象输入缺失检查、2025 年外样本年度用电量误差。城市级负荷和电源出力是基于公开气象数据和参数化模型计算的估计值，不能表述为城市调度实测值。风电出力使用 100m 风速作为轮毂高度近似，负荷气象指数使用 10m 风速。

## 关键文件

- `src/pages/CarbonDispatchPage.tsx` 低碳调度决策沙盘
- `项目研究报告.md` 研究方案、数据口径、创新点和进展
- `竞赛答辩材料.md` 答辩讲稿和现场演示脚本，正文已更新到 v1.4 数据口径
- `public/model-card.json` 模型输入、输出、假设与限制
- `data_pipeline/derive_model_evaluation.py` 从已提交回放离线生成因素权重和不确定性区间
- `data_pipeline/verify_outputs.py` 无网络数据完整性校验脚本
- `model/src/export_supply_demand.py` 仅用于手动刷新“运行时快照” `supply-demand-all.json`，不参与两年外样本验证

低碳调度页面支持导出当前情景的 CSV 结果，也提供模型卡入口，方便现场答辩时核验口径。

## 仓库结构

仓库只保留当前运行所需的源码、模型、两年数据归档、独立验证中心和答辩文档。旧版 Maven 流水线、旧版每日覆盖任务和未被页面引用的历史 JSON 已移除。GitHub Actions 只执行 lint、生产构建和离线数据校验，不会改写展示数据。

本地复核可以执行：

```bash
pnpm run lint
pnpm run build
python data_pipeline/verify_outputs.py
```

## 答辩建议

1. 先展示极端高温情景，说明系统如何提高备用率保障供电安全。
2. 切换到低碳平衡情景，拖动可转移负荷比例，展示削峰和新能源消纳变化。
3. 说明年减排潜力按碳排放因子与年利用小时估算，参数公开且可复现。
4. 最后回到风险地图，说明决策结果可以回传到城市风险预警闭环。
