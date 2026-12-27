"""采集两年气象数据，运行安徽 16 市供需模型，并生成独立验证结果。

时间窗口默认是最近两个完整自然年 2024-01-01 至 2025-12-31。
天气数据来自 Open-Meteo Historical Weather API 的显式 ERA5 再分析模型，
每个城市抓取逐小时温度、湿度、降水、云量、10m/100m 风速、短波辐射和天气代码。

输出
  public/data/weather-history-two-year.json       每日气象特征
  public/data/two-year-supply-demand.json         每日供需与风险结果
  public/data/two-year-validation.json            独立验证指标
  validation-dashboard/validation-data.json      验证页数据

运行
  $env:HTTPS_PROXY = "http://127.0.0.1:7897"
  python data_pipeline/collect_two_years.py

说明
  安徽省 2024/2025 年全社会用电量只用于年度外样本校准和检验，
  不伪装成城市级实测负荷。城市级负荷、电源出力由公开气象数据和模型公式计算，
  输出中保留 source、calibration 和 limitations 字段，便于答辩时追溯口径。
"""

from __future__ import annotations

import json
import math
import os
import sys
import time
import csv
import gzip
import hashlib
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from statistics import mean

try:
    sys.stdout.reconfigure(encoding="utf-8")
except AttributeError:
    pass

ROOT = Path(__file__).resolve().parents[1]
MODEL_SRC = ROOT / "model" / "src"
sys.path.insert(0, str(MODEL_SRC))

from config.cities import CITIES, city_info  # noqa: E402
from models.irradiance_model import estimate_ghi  # noqa: E402
from models.load_model import calc_load_v2  # noqa: E402
from models.pv_model import calc_pv_output  # noqa: E402
from models.supply_balance import calc_gap, calc_supply, classify_risk  # noqa: E402
from models.thermal_model import calc_thermal_power_v2  # noqa: E402
from models.wind_model import calc_wind_power  # noqa: E402


START_DATE = os.getenv("START_DATE", "2024-01-01")
END_DATE = os.getenv("END_DATE", "2025-12-31")
TIMEZONE = "Asia/Shanghai"
GENERATED_AT = os.getenv("GENERATED_AT", f"{END_DATE}T23:59:59+08:00")
API_URL = "https://archive-api.open-meteo.com/v1/archive"
OPEN_METEO_MODEL = os.getenv("OPEN_METEO_MODEL", "era5")

# 安徽省全社会用电量，单位为亿千瓦时。
# 2024 来源：国网安徽省电力有限公司公开监管信息。
# 2025 来源：安徽皖能环保股份有限公司公开年度能源运行信息。
OFFICIAL_ANNUAL_BILLION_KWH = {2024: 3597.9, 2025: 3736.0}

WEATHER_FIELDS = (
    "temperature_2m",
    "relative_humidity_2m",
    "precipitation",
    "cloud_cover",
    "wind_speed_10m",
    "wind_speed_100m",
    "shortwave_radiation",
    "weather_code",
)

# 24 小时负荷形状，归一化后与气象敏感性模型相乘。
LOAD_PROFILE_RAW = [
    0.79, 0.76, 0.74, 0.73, 0.74, 0.78,
    0.88, 0.98, 1.06, 1.08, 1.05, 1.01,
    0.98, 0.96, 0.95, 0.98, 1.04, 1.12,
    1.18, 1.16, 1.08, 1.00, 0.92, 0.84,
]
PROFILE_MEAN = mean(LOAD_PROFILE_RAW)
LOAD_PROFILE = [x / PROFILE_MEAN for x in LOAD_PROFILE_RAW]


def proxy_opener() -> urllib.request.OpenerDirector:
    proxy = os.getenv("HTTPS_PROXY") or os.getenv("https_proxy") or os.getenv("HTTP_PROXY")
    if proxy:
        return urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener()


OPENER = proxy_opener()


def fetch_json(url: str, retries: int = 4) -> dict:
    last_error: Exception | None = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "power-risk-platform/1.2"})
            with OPENER.open(request, timeout=180) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # pragma: no cover - network retry branch
            last_error = exc
            time.sleep(2 ** attempt)
    raise RuntimeError(f"请求失败: {url} / {last_error}")


def build_url(lat: float, lon: float) -> str:
    query = {
        "latitude": lat,
        "longitude": lon,
        "start_date": START_DATE,
        "end_date": END_DATE,
        "hourly": ",".join(WEATHER_FIELDS),
        "timezone": TIMEZONE,
        "temperature_unit": "celsius",
        "wind_speed_unit": "kmh",
        "precipitation_unit": "mm",
        "models": OPEN_METEO_MODEL,
        "cell_selection": "nearest",
    }
    return f"{API_URL}?{urllib.parse.urlencode(query)}"


def safe_float(value, default: float = 0.0) -> float:
    if value is None:
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def average(values: list[float]) -> float:
    valid = [v for v in values if v is not None and math.isfinite(v)]
    return mean(valid) if valid else 0.0


def percentile(values: list[float], p: float) -> float:
    valid = sorted(v for v in values if v is not None and math.isfinite(v))
    if not valid:
        return 0.0
    index = (len(valid) - 1) * p
    low = math.floor(index)
    high = math.ceil(index)
    if low == high:
        return valid[low]
    return valid[low] * (high - index) + valid[high] * (index - low)


def billion_kwh_to_mwh(value: float) -> float:
    return value * 100_000.0


def datetime_from_iso(value: str) -> datetime:
    return datetime.fromisoformat(value)


def daily_weather(records: list[dict]) -> list[dict]:
    grouped: dict[str, list[dict]] = defaultdict(list)
    for record in records:
        grouped[record["timestamp"][:10]].append(record)
    result = []
    for day, rows in sorted(grouped.items()):
        temps = [r["temperature"] for r in rows]
        precip = sum(r["precipitation"] for r in rows)
        winds = [r["windSpeed"] for r in rows]
        ghi = [r["ghi"] for r in rows]
        rain_hours = sum(1 for r in rows if r["precipitation"] > 0.1)
        weather_codes = [r["weatherCode"] for r in rows]
        code_counts = {code: weather_codes.count(code) for code in set(weather_codes)}
        weather_code_mode = min(code for code, count in code_counts.items() if count == max(code_counts.values()))
        result.append({
            "date": day,
            "avgTemp": round(average(temps), 2),
            "maxTemp": round(max(temps), 2),
            "minTemp": round(min(temps), 2),
            "precipitation": round(precip, 2),
            "avgWindSpeed": round(average(winds), 2),
            "avgWindSpeed100m": round(average([r["windSpeed100m"] for r in rows]), 2),
            "avgGhi": round(average(ghi), 2),
            "maxGhi": round(max(ghi), 2),
            "rainHours": rain_hours,
            "heatwave": max(temps) >= 35,
            "coldwave": min(temps) <= -5,
            "weatherCodeMode": weather_code_mode,
        })
    return result


def load_raw_city(city: dict) -> list[dict]:
    cache_dir = ROOT / "data_pipeline" / "raw"
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_file = cache_dir / f"{city['city_id']}_{START_DATE}_{END_DATE}_{OPEN_METEO_MODEL}.json"
    if cache_file.exists():
        payload = json.loads(cache_file.read_text(encoding="utf-8"))
    else:
        url = build_url(city["lat"], city["lon"])
        payload = fetch_json(url)
        cache_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    hourly = payload.get("hourly", {})
    times = hourly.get("time", [])
    values = {field: hourly.get(field, []) for field in WEATHER_FIELDS}
    if not times or any(len(values[field]) != len(times) for field in WEATHER_FIELDS):
        lengths = {field: len(values[field]) for field in WEATHER_FIELDS}
        raise RuntimeError(f"{city['name']} 返回字段长度不一致: times={len(times)}, fields={lengths}")
    missing = {field: sum(value is None for value in values[field]) for field in WEATHER_FIELDS}
    if any(missing.values()):
        raise RuntimeError(f"{city['name']} 存在缺失小时字段: {missing}")
    if len(set(times)) != len(times):
        raise RuntimeError(f"{city['name']} 存在重复时间戳")
    records = []
    for i, timestamp in enumerate(times):
        temperature = safe_float(values["temperature_2m"][i] if i < len(values["temperature_2m"]) else None)
        humidity = safe_float(values["relative_humidity_2m"][i] if i < len(values["relative_humidity_2m"]) else None)
        precipitation = safe_float(values["precipitation"][i] if i < len(values["precipitation"]) else None)
        cloud = safe_float(values["cloud_cover"][i] if i < len(values["cloud_cover"]) else None) / 100.0
        wind_kmh = safe_float(values["wind_speed_10m"][i] if i < len(values["wind_speed_10m"]) else None)
        wind_100_kmh = safe_float(values["wind_speed_100m"][i] if i < len(values["wind_speed_100m"]) else None)
        radiation = safe_float(values["shortwave_radiation"][i] if i < len(values["shortwave_radiation"]) else None)
        code = int(round(safe_float(values["weather_code"][i] if i < len(values["weather_code"]) else None)))
        records.append({
            "timestamp": timestamp,
            "temperature": temperature,
            "humidity": humidity,
            "precipitation": precipitation,
            "cloud": max(0.0, min(1.0, cloud)),
            "windSpeed": wind_kmh / 3.6,
            "windSpeed100m": wind_100_kmh / 3.6,
            "ghi": max(0.0, radiation),
            "weatherCode": code,
        })
    expected = (date.fromisoformat(END_DATE) - date.fromisoformat(START_DATE)).days + 1
    expected_hours = expected * 24
    if len(records) != expected_hours:
        raise RuntimeError(f"{city['name']} 返回 {len(records)} 小时，预期 {expected_hours} 小时")
    return records


def hourly_model(city: dict, weather_rows: list[dict]) -> list[dict]:
    info = city_info(city["name"])
    output = []
    for weather in weather_rows:
        dt = datetime_from_iso(weather["timestamp"])
        hour = dt.hour
        pv = calc_pv_output(info["pv_capacity"], weather["ghi"], weather["temperature"])
        wind = calc_wind_power(info["wind_capacity"], weather["windSpeed100m"])
        thermal = calc_thermal_power_v2(hour, capacity=info["thermal_capacity"])
        weather_load = calc_load_v2(info["p_l0"], weather["temperature"], weather["windSpeed"])
        load = weather_load * LOAD_PROFILE[hour]
        supply = calc_supply(pv, wind, thermal)
        gap = calc_gap(supply, load)
        risk = classify_risk(gap, load)
        output.append({
            "timestamp": weather["timestamp"],
            "solarMW": round(max(0.0, pv), 4),
            "windMW": round(max(0.0, wind), 4),
            "thermalMW": round(max(0.0, thermal), 4),
            "loadMW": round(max(0.0, load), 4),
            "supplyMW": round(max(0.0, supply), 4),
            "gapMW": round(gap, 4),
            "riskLevel": risk["level"],
            "riskRatioPct": round(risk["ratio"], 4),
            "renewableShare": round((pv + wind) / load * 100 if load > 0 else 0.0, 4),
        })
    return output


def daily_supply(rows: list[dict]) -> list[dict]:
    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        grouped[row["timestamp"][:10]].append(row)
    result = []
    for day, values in sorted(grouped.items()):
        load = sum(r["loadMW"] for r in values)
        supply = sum(r["supplyMW"] for r in values)
        solar = sum(r["solarMW"] for r in values)
        wind = sum(r["windMW"] for r in values)
        thermal = sum(r["thermalMW"] for r in values)
        gaps = [r["gapMW"] for r in values]
        max_load = max(r["loadMW"] for r in values)
        min_gap = min(gaps)
        avg_gap = average(gaps)
        result.append({
            "date": day,
            "loadMWh": round(load, 2),
            "supplyMWh": round(supply, 2),
            "solarMWh": round(solar, 2),
            "windMWh": round(wind, 2),
            "thermalMWh": round(thermal, 2),
            "avgGapMW": round(avg_gap, 2),
            "minGapMW": round(min_gap, 2),
            "maxLoadMW": round(max_load, 2),
            "renewableShare": round((solar + wind) / load * 100 if load else 0.0, 2),
            "riskHours": sum(1 for r in values if r["gapMW"] < 0),
            "criticalHours": sum(1 for r in values if r["riskLevel"] in {"orange", "red"}),
        })
    return result


def monthly_supply(city_rows: dict[str, list[dict]]) -> list[dict]:
    """把 16 市逐小时结果汇总为省级月度序列，便于趋势图和答辩复核。"""
    grouped: dict[str, list[dict]] = defaultdict(list)
    for rows in city_rows.values():
        for row in rows:
            grouped[row["timestamp"][:7]].append(row)
    result = []
    for month, values in sorted(grouped.items()):
        load = sum(r["loadMW"] for r in values)
        supply = sum(r["supplyMW"] for r in values)
        solar = sum(r["solarMW"] for r in values)
        wind = sum(r["windMW"] for r in values)
        result.append({
            "month": month,
            "loadMWh": round(load, 2),
            "supplyMWh": round(supply, 2),
            "solarMWh": round(solar, 2),
            "windMWh": round(wind, 2),
            "thermalMWh": round(sum(r["thermalMW"] for r in values), 2),
            "avgGapMW": round(average([r["gapMW"] for r in values]), 2),
            "minGapMW": round(min(r["gapMW"] for r in values), 2),
            "maxLoadMW": round(max(r["loadMW"] for r in values), 2),
            "renewableShare": round((solar + wind) / load * 100 if load else 0.0, 2),
            "riskHours": sum(1 for r in values if r["gapMW"] < 0),
            "criticalHours": sum(1 for r in values if r["riskLevel"] in {"orange", "red"}),
        })
    return result


def write_hourly_archive(city_rows: dict[str, list[dict]], output_path: Path) -> None:
    """写入可复核的逐小时压缩 CSV，避免只保留日汇总。"""
    fields = [
        "city", "timestamp", "solarMW", "windMW", "thermalMW", "loadMW",
        "supplyMW", "gapMW", "riskLevel", "riskRatioPct", "renewableShare",
    ]
    with gzip.open(output_path, "wt", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        for city_name in sorted(city_rows):
            for row in city_rows[city_name]:
                writer.writerow({"city": city_name, **{key: row[key] for key in fields[1:]}})


def write_weather_hourly_archive(raw_hourly: dict[str, list[dict]], output_path: Path) -> None:
    """写入逐小时气象输入，便于独立复算模型。"""
    fields = [
        "city", "timestamp", "temperature", "humidity", "precipitation", "cloud",
        "windSpeed", "windSpeed100m", "ghi", "weatherCode",
    ]
    with gzip.open(output_path, "wt", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        for city_name in sorted(raw_hourly):
            for row in raw_hourly[city_name]:
                writer.writerow({"city": city_name, **{key: row[key] for key in fields[1:]}})


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def annual_total(rows: list[dict], year: int, field: str) -> float:
    return sum(r[field] for r in rows if r["timestamp"].startswith(f"{year}-"))


def validate(all_cities: list[dict], raw_hourly: dict[str, list[dict]], model_hourly: dict[str, list[dict]], calibration: dict) -> dict:
    expected_hours = ((date.fromisoformat(END_DATE) - date.fromisoformat(START_DATE)).days + 1) * 24
    expected_total = expected_hours * len(CITIES)
    actual_total = sum(len(rows) for rows in raw_hourly.values())
    missing_rate = 1.0 - actual_total / expected_total if expected_total else 1.0

    identity_errors = []
    pv_violations = 0
    wind_violations = 0
    weather_field_violations = 0
    for city in CITIES:
        info = city_info(city["name"])
        for raw, row in zip(raw_hourly[city["name"]], model_hourly[city["name"]]):
            if any(not math.isfinite(float(raw[field])) for field in ("temperature", "humidity", "precipitation", "cloud", "windSpeed", "windSpeed100m", "ghi", "weatherCode")):
                weather_field_violations += 1
            identity_errors.append(abs(row["supplyMW"] - row["solarMW"] - row["windMW"] - row["thermalMW"]))
            if row["solarMW"] < -1e-6 or row["solarMW"] > info["pv_capacity"] * 1.001:
                pv_violations += 1
            if row["windMW"] < -1e-6 or row["windMW"] > info["wind_capacity"] * 1.001:
                wind_violations += 1

    # 外样本年度检验：只用 2024 年的官方总量校准，直接外推 2025 年。
    # main() 在调用本函数前已经把 2024 校准系数应用到每个小时的 loadMW，
    # 这里直接汇总校准后的结果，避免重复乘系数。
    calibrated_2024 = sum(annual_total(model_hourly[name], 2024, "loadMW") for name in model_hourly)
    calibrated_2025 = sum(annual_total(model_hourly[name], 2025, "loadMW") for name in model_hourly)
    predicted_2024_mwh = calibrated_2024
    predicted_2025_mwh = calibrated_2025
    actual_2024_mwh = billion_kwh_to_mwh(OFFICIAL_ANNUAL_BILLION_KWH[2024])
    actual_2025_mwh = billion_kwh_to_mwh(OFFICIAL_ANNUAL_BILLION_KWH[2025])
    predicted_growth = predicted_2025_mwh / predicted_2024_mwh - 1.0
    actual_growth = actual_2025_mwh / actual_2024_mwh - 1.0

    def metric(name: str, value: float, threshold: float, unit: str, passed: bool | None = None, note: str = "", severity: str = "hard") -> dict:
        ok = value <= threshold if passed is None else passed
        return {"name": name, "value": round(value, 6), "threshold": threshold, "unit": unit, "pass": ok, "note": note, "severity": severity}

    metrics = [
        metric("数据完整率", (1 - missing_rate) * 100, 99.5, "%", (1 - missing_rate) * 100 >= 99.5, "16 市 × 731 天 × 24 小时"),
        metric("供需恒等式最大误差", max(identity_errors or [0.0]), 0.001, "MW", note="supply = solar + wind + thermal"),
        metric("光伏出力边界违规小时", pv_violations, 0, "小时"),
        metric("风电出力边界违规小时", wind_violations, 0, "小时"),
        metric("气象输入缺失或非数值小时", weather_field_violations, 0, "小时", note="温度/湿度/降水/云量/10m风/100m风/GHI/WMO代码"),
        metric("2025 年度用电量外样本误差", abs(predicted_2025_mwh - actual_2025_mwh) / actual_2025_mwh * 100, 8.0, "%", note="只用 2024 年官方总量校准"),
        metric("年度增速方向诊断", 0 if predicted_growth * actual_growth >= 0 else 1, 0, "布尔", note=f"预测 {predicted_growth * 100:.2f}% / 官方 {actual_growth * 100:.2f}%，模型未输入宏观经济趋势", severity="diagnostic"),
    ]

    city_metrics = []
    for city in CITIES:
        name = city["name"]
        rows = model_hourly[name]
        city_metrics.append({
            "city": name,
            "hours": len(rows),
            "avgLoadMW": round(average([r["loadMW"] for r in rows]), 2),
            "avgRenewableShare": round(average([r["renewableShare"] for r in rows]), 2),
            "negativeGapHours": sum(1 for r in rows if r["gapMW"] < 0),
            "criticalHours": sum(1 for r in rows if r["riskLevel"] in {"orange", "red"}),
        })

    return {
        "metadata": {
            "generatedAt": GENERATED_AT,
            "startDate": START_DATE,
            "endDate": END_DATE,
            "timezone": TIMEZONE,
            "source": f"Open-Meteo Historical Weather API / {OPEN_METEO_MODEL}",
            "sourceModel": OPEN_METEO_MODEL,
            "officialBenchmarks": {
                "2024_billion_kwh": OFFICIAL_ANNUAL_BILLION_KWH[2024],
                "2025_billion_kwh": OFFICIAL_ANNUAL_BILLION_KWH[2025],
            },
            "calibration": calibration,
        },
        "metrics": metrics,
        "cityMetrics": city_metrics,
        "annualCheck": {
            "predicted2024TWh": round(predicted_2024_mwh / 1_000_000, 4),
            "official2024TWh": round(actual_2024_mwh / 1_000_000, 4),
            "predicted2025TWh": round(predicted_2025_mwh / 1_000_000, 4),
            "official2025TWh": round(actual_2025_mwh / 1_000_000, 4),
            "predictedGrowthPct": round(predicted_growth * 100, 4),
            "officialGrowthPct": round(actual_growth * 100, 4),
        },
        "methodology": [
            "天气变量直接来自 Open-Meteo 历史接口，逐小时记录不使用随机数。",
            "光伏使用短波辐射和组件温度修正，风电使用切入/额定/切出分段功率曲线。",
            "负荷由气象敏感性模型和归一化日负荷曲线计算，按 2024 年省级官方总量做一次校准。",
            "2025 年只沿用 2024 年校准系数进行外样本检验，未重新拟合。",
            "城市级负荷和出力属于模型估计，不能表述为城市调度实测值。",
            "风电出力使用 100m 风速作为轮毂高度近似，负荷气象指数使用 10m 风速。",
        ],
    }


def main() -> None:
    data_dir = ROOT / "public" / "data"
    pipeline_dir = ROOT / "data_pipeline"
    validation_dir = ROOT / "validation-dashboard"
    data_dir.mkdir(parents=True, exist_ok=True)
    pipeline_dir.mkdir(parents=True, exist_ok=True)
    validation_dir.mkdir(parents=True, exist_ok=True)

    raw_hourly: dict[str, list[dict]] = {}
    model_hourly: dict[str, list[dict]] = {}
    weather_output = []
    supply_output = []
    expected_hours = ((date.fromisoformat(END_DATE) - date.fromisoformat(START_DATE)).days + 1) * 24

    for index, city in enumerate(CITIES, start=1):
        print(f"[{index:02d}/{len(CITIES)}] {city['name']} 下载 {START_DATE} ~ {END_DATE} ...", flush=True)
        raw = load_raw_city(city)
        modeled = hourly_model(city, raw)
        raw_hourly[city["name"]] = raw
        model_hourly[city["name"]] = modeled
        info = city_info(city["name"])
        weather_output.append({
            "city": city["name"],
            "latitude": city["lat"],
            "longitude": city["lon"],
            "records": daily_weather(raw),
        })
        supply_output.append({
            "city": city["name"],
            "capacity": {
                "pvMW": info["pv_capacity"],
                "windMW": info["wind_capacity"],
                "thermalMW": info["thermal_capacity"],
                "baseLoadMW": info["p_l0"],
            },
            "days": daily_supply(modeled),
        })
        print(f"    ✅ {len(raw)}/{expected_hours} 小时，{len(weather_output[-1]['records'])} 天", flush=True)
        time.sleep(0.2)

    raw_2024 = sum(annual_total(model_hourly[name], 2024, "loadMW") for name in model_hourly)
    official_2024_mwh = billion_kwh_to_mwh(OFFICIAL_ANNUAL_BILLION_KWH[2024])
    calibration = {
        "loadScale": official_2024_mwh / raw_2024 if raw_2024 else 1.0,
        "targetYear": 2024,
        "targetBillionKwh": OFFICIAL_ANNUAL_BILLION_KWH[2024],
        "rawModelMWhBeforeScale": round(raw_2024, 2),
        "source": "国网安徽省电力有限公司公开监管信息",
    }

    # 对输出的小时负荷应用 2024 年校准系数，再重新聚合日结果。
    for name, rows in model_hourly.items():
        for row in rows:
            row["loadMW"] = round(row["loadMW"] * calibration["loadScale"], 4)
            row["gapMW"] = round(row["supplyMW"] - row["loadMW"], 4)
            risk = classify_risk(row["gapMW"], row["loadMW"])
            row["riskLevel"] = risk["level"]
            row["riskRatioPct"] = round(risk["ratio"], 4)
            row["renewableShare"] = round((row["solarMW"] + row["windMW"]) / row["loadMW"] * 100 if row["loadMW"] else 0.0, 4)
    for item in supply_output:
        item["days"] = daily_supply(model_hourly[item["city"]])

    province_by_date: dict[str, list[dict]] = defaultdict(list)
    for rows in model_hourly.values():
        for row in rows:
            province_by_date[row["timestamp"][:10]].append(row)
    province_daily = []
    for day, rows in sorted(province_by_date.items()):
        load = sum(r["loadMW"] for r in rows)
        supply = sum(r["supplyMW"] for r in rows)
        solar = sum(r["solarMW"] for r in rows)
        wind = sum(r["windMW"] for r in rows)
        province_daily.append({
            "date": day,
            "loadMWh": round(sum(r["loadMW"] for r in rows), 2),
            "supplyMWh": round(sum(r["supplyMW"] for r in rows), 2),
            "solarMWh": round(sum(r["solarMW"] for r in rows), 2),
            "windMWh": round(sum(r["windMW"] for r in rows), 2),
            "thermalMWh": round(sum(r["thermalMW"] for r in rows), 2),
            "avgGapMW": round(average([r["gapMW"] for r in rows]), 2),
            "minGapMW": round(min(r["gapMW"] for r in rows), 2),
            "maxLoadMW": round(max(r["loadMW"] for r in rows), 2),
            "renewableShare": round((solar + wind) / load * 100 if load else 0.0, 2),
            "riskHours": sum(1 for r in rows if r["gapMW"] < 0),
            "criticalHours": sum(1 for r in rows if r["riskLevel"] in {"orange", "red"}),
        })

    province_monthly = monthly_supply(model_hourly)
    validation = validate(supply_output, raw_hourly, model_hourly, calibration)
    metadata = {
        "generatedAt": GENERATED_AT,
        "startDate": START_DATE,
        "endDate": END_DATE,
        "timezone": TIMEZONE,
        "source": f"Open-Meteo Historical Weather API / {OPEN_METEO_MODEL}",
        "sourceModel": OPEN_METEO_MODEL,
        "sourceUrl": build_url(CITIES[0]["lat"], CITIES[0]["lon"]),
        "cityCount": len(CITIES),
        "expectedHourlyRecords": expected_hours * len(CITIES),
        "units": {"temperature": "°C", "windSpeed10m": "m/s", "windSpeed100m": "m/s", "ghi": "W/m²", "energy": "MWh", "power": "MW"},
        "limitations": ["Open-Meteo 为再分析数据，不等同于单站实测", "城市级负荷由模型估计", "电源出力未包含潮流、网损、启停和辅助服务市场约束", "风电出力使用 100m 风速作为轮毂高度近似，负荷气象指数使用 10m 风速"],
    }
    weather_payload = {"metadata": metadata, "cities": weather_output}
    supply_payload = {
        "metadata": {**metadata, "calibration": calibration},
        "cities": supply_output,
        "provinceDaily": province_daily,
        "provinceMonthly": province_monthly,
    }

    (data_dir / "weather-history-two-year.json").write_text(json.dumps(weather_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (data_dir / "two-year-supply-demand.json").write_text(json.dumps(supply_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (data_dir / "two-year-validation.json").write_text(json.dumps(validation, ensure_ascii=False, indent=2), encoding="utf-8")
    (validation_dir / "validation-data.json").write_text(json.dumps(validation, ensure_ascii=False, indent=2), encoding="utf-8")
    hourly_archive = data_dir / "two-year-hourly-supply-demand.csv.gz"
    write_hourly_archive(model_hourly, hourly_archive)
    weather_hourly_archive = data_dir / "two-year-hourly-weather.csv.gz"
    write_weather_hourly_archive(raw_hourly, weather_hourly_archive)

    checksummed_files = [
        data_dir / "weather-history-two-year.json",
        data_dir / "two-year-supply-demand.json",
        data_dir / "two-year-validation.json",
        hourly_archive,
        weather_hourly_archive,
    ]
    checksums = {
        path.name: {"bytes": path.stat().st_size, "sha256": sha256_file(path)}
        for path in checksummed_files
    }
    (pipeline_dir / "checksums.json").write_text(json.dumps(checksums, ensure_ascii=False, indent=2), encoding="utf-8")

    manifest = {
        "generatedAt": metadata["generatedAt"],
        "window": {"startDate": START_DATE, "endDate": END_DATE, "timezone": TIMEZONE},
        "source": {"name": "Open-Meteo Historical Weather API", "url": "https://open-meteo.com/en/docs/historical-weather-api", "apiUrl": API_URL, "model": OPEN_METEO_MODEL, "variables": list(WEATHER_FIELDS)},
        "officialBenchmarks": [
            {"year": 2024, "value": OFFICIAL_ANNUAL_BILLION_KWH[2024], "unit": "亿千瓦时", "url": "https://www.95598.cn/omg-static/omg-static/99303121448119169026000674496133.pdf"},
            {"year": 2025, "value": OFFICIAL_ANNUAL_BILLION_KWH[2025], "unit": "亿千瓦时", "url": "https://www.ahwnhb.com/info/2112/374412.htm"},
        ],
        "outputs": ["public/data/weather-history-two-year.json", "public/data/two-year-supply-demand.json", "public/data/two-year-validation.json", "public/data/two-year-hourly-supply-demand.csv.gz", "public/data/two-year-hourly-weather.csv.gz", "validation-dashboard/validation-data.json", "data_pipeline/checksums.json"],
        "recordCounts": {"cities": len(CITIES), "hourly": expected_hours * len(CITIES), "dailyCity": len(CITIES) * len(weather_output[0]["records"]), "provinceDaily": len(province_daily), "provinceMonthly": len(province_monthly)},
        "checksums": checksums,
    }
    (pipeline_dir / "collection-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n✅ 两年数据和模型结果已写入 public/data")
    print(f"✅ 2025 外样本预测: {validation['annualCheck']['predicted2025TWh']} TWh，官方基准: {validation['annualCheck']['official2025TWh']} TWh")
    hard = [item for item in validation["metrics"] if item.get("severity") != "diagnostic"]
    print(f"✅ 硬性验证指标: {sum(1 for item in hard if item['pass'])}/{len(hard)} 通过；诊断项 {len(validation['metrics']) - len(hard)} 项")


if __name__ == "__main__":
    main()
