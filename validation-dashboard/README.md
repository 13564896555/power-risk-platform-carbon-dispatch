# 独立验证中心

这是与主平台分离的复核页面，用于验证数据管道和供需模型的计算正确性。

## 运行

在仓库根目录执行：

```bash
python -m http.server 4174 --directory validation-dashboard
```

浏览器打开 `http://127.0.0.1:4174/`。

## 验证内容

- 两年、16 市、逐小时数据完整率
- `supply = solar + wind + thermal` 供需恒等式误差
- 光伏和风电出力边界
- 气象字段缺失或非数值小时
- 2024 年校准后直接外推 2025 年的年度用电量误差
- 预测增速与官方年度增速的方向一致性

验证结果由 `data_pipeline/collect_two_years.py` 生成，页面只读取 `validation-data.json`，不会改写主平台页面。离线完整性校验可运行 `python data_pipeline/verify_outputs.py`。
