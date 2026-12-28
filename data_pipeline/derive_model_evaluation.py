"""Derive empirical factor weights and uncertainty bands from committed replay data.

The script is intentionally offline. It never fabricates observations and never uses
the official 2025 benchmark to fit the factor weights. All city scores come from the
committed two-year replay and are written as a small, reviewable JSON artifact.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from statistics import mean

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "public" / "data"
SUPPLY_FILE = DATA_DIR / "two-year-supply-demand.json"
WEATHER_FILE = DATA_DIR / "weather-history-two-year.json"
OUTPUT_FILE = DATA_DIR / "model-evaluation.json"

FACTOR_DEFINITIONS = {
    "极端天气频率": "两年 ERA5 日记录中高温、寒潮、暴雨和低温降水事件的发生率",
    "电源结构脆弱性": "平均新能源占比的反向指标，反映对常规电源的依赖程度",
    "负荷峰值压力": "日最大负荷 P95 相对日均负荷的峰值压力",
    "跨区调度缓冲（代理）": "小时缺口率的代理指标，不等同于线路潮流或联络线实测",
    "备用容量压力": "火电可用容量相对日最大负荷 P95 的不足程度",
    "净供需缺口压力": "日均负供需缺口相对日最大负荷的幅度",
}


def clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def round_value(value: float, digits: int = 4) -> float:
    return round(float(value), digits)


def quantile(values: list[float], probability: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    if len(ordered) == 1:
        return ordered[0]
    position = (len(ordered) - 1) * probability
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return ordered[lower]
    return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower)


def normalized(value: float, values: list[float]) -> float:
    low = min(values)
    high = max(values)
    if math.isclose(low, high):
        return 0.5
    return clamp((value - low) / (high - low), 0.0, 1.0)


def trend_label(current: float, previous: float) -> str:
    if math.isclose(previous, 0.0, abs_tol=1e-9):
        return "stable"
    change = (current - previous) / abs(previous)
    if change > 0.03:
        return "up"
    if change < -0.03:
        return "down"
    return "stable"


def load_inputs() -> tuple[dict, dict]:
    supply = json.loads(SUPPLY_FILE.read_text(encoding="utf-8"))
    weather = json.loads(WEATHER_FILE.read_text(encoding="utf-8"))
    if len(supply.get("cities", [])) != 16 or len(weather.get("cities", [])) != 16:
        raise SystemExit("two-year replay must contain all 16 cities")
    return supply, weather


def weather_event_count(records: list[dict]) -> int:
    count = 0
    hot_dry_streak = 0
    for record in records:
        severe = bool(record.get("heatwave")) or bool(record.get("coldwave"))
        severe = severe or float(record.get("precipitation", 0.0)) >= 50.0
        severe = severe or (
            float(record.get("precipitation", 0.0)) >= 10.0
            and float(record.get("avgTemp", 99.0)) <= 0.0
        )
        if severe:
            count += 1
        if float(record.get("avgTemp", 0.0)) >= 30.0 and float(record.get("precipitation", 0.0)) < 1.0:
            hot_dry_streak += 1
        else:
            hot_dry_streak = 0
        if hot_dry_streak == 7:
            count += 1
            hot_dry_streak = 0
    return count


def daily_features(city_payload: dict) -> dict[str, float]:
    days = city_payload["days"]
    load = [float(row["loadMWh"]) for row in days]
    renewable = [float(row["renewableShare"]) for row in days]
    peak = [float(row["maxLoadMW"]) for row in days]
    shortage_hours = sum(float(row["riskHours"]) for row in days)
    negative_gap = sum(max(0.0, -float(row["avgGapMW"])) for row in days)
    total_hours = len(days) * 24
    return {
        "days": float(len(days)),
        "loadMean": mean(load),
        "renewableMean": mean(renewable),
        "peakP95": quantile(peak, 0.95),
        "peakPressure": quantile(peak, 0.95) / max(mean(load) / 24.0, 1.0),
        "shortageRate": shortage_hours / max(total_hours, 1),
        "gapPressure": negative_gap / max(sum(peak), 1.0),
    }


def uncertainty_record(rows: list[dict], year: int) -> dict:
    selected = [row for row in rows if row["date"].startswith(f"{year}-")]
    if not selected:
        return {"year": year, "sampleDays": 0}
    renewable = [float(row["renewableShare"]) for row in selected]
    shortage = [float(row["riskHours"]) / 24.0 for row in selected]
    gap = [max(0.0, -float(row["avgGapMW"])) for row in selected]
    return {
        "year": year,
        "sampleDays": len(selected),
        "renewableShare": {
            "mean": round_value(mean(renewable), 2),
            "p05": round_value(quantile(renewable, 0.05), 2),
            "p95": round_value(quantile(renewable, 0.95), 2),
        },
        "shortageHoursPerDay": {
            "mean": round_value(mean(shortage), 2),
            "p05": round_value(quantile(shortage, 0.05), 2),
            "p95": round_value(quantile(shortage, 0.95), 2),
        },
        "dailyShortageGapMW": {
            "mean": round_value(mean(gap), 2),
            "p05": round_value(quantile(gap, 0.05), 2),
            "p95": round_value(quantile(gap, 0.95), 2),
        },
    }


def build_evaluation(supply: dict, weather: dict) -> dict:
    supply_by_city = {item["city"]: item for item in supply["cities"]}
    weather_by_city = {item["city"]: item for item in weather["cities"]}
    raw: dict[str, dict[str, float]] = {}
    year_raw: dict[str, dict[int, dict[str, float]]] = {}

    for city, item in supply_by_city.items():
        features = daily_features(item)
        weather_records = weather_by_city[city]["records"]
        features["extremeRate"] = weather_event_count(weather_records) / max(len(weather_records), 1)
        thermal_capacity = float(item["capacity"]["thermalMW"])
        features["reservePressure"] = clamp(
            1.0 - thermal_capacity / max(features["peakP95"], 1.0), 0.0, 1.0
        )
        features["structureVulnerability"] = clamp(1.0 - features["renewableMean"] / 100.0, 0.0, 1.0)
        raw[city] = features
        year_raw[city] = {}
        for year in (2024, 2025):
            day_rows = [row for row in item["days"] if row["date"].startswith(f"{year}-")]
            year_raw[city][year] = daily_features({"days": day_rows})
            year_raw[city][year]["extremeRate"] = weather_event_count(
                [row for row in weather_by_city[city]["records"] if row["date"].startswith(f"{year}-")]
            ) / max(len(day_rows), 1)

    feature_keys = ["extremeRate", "structureVulnerability", "peakPressure", "shortageRate", "reservePressure", "gapPressure"]
    feature_values = {key: [raw[city][key] for city in raw] for key in feature_keys}
    cities = []
    for city in sorted(raw):
        factors = []
        for key, label in zip(feature_keys, FACTOR_DEFINITIONS):
            score = 0.15 + 0.80 * normalized(raw[city][key], feature_values[key])
            previous = year_raw[city][2024].get(key, raw[city][key])
            current = year_raw[city][2025].get(key, raw[city][key])
            factors.append({
                "factor": label,
                "weight": round_value(score, 2),
                "trend": trend_label(current, previous),
                "description": FACTOR_DEFINITIONS[label],
                "rawValue": round_value(raw[city][key], 6),
            })
        cities.append({
            "city": city,
            "sampleDays": int(raw[city]["days"]),
            "sampleHours": int(raw[city]["days"] * 24),
            "factors": factors,
        })

    province_daily = supply.get("provinceDaily", [])
    city_uncertainty = []
    for city, item in sorted(supply_by_city.items()):
        city_uncertainty.append({
            "city": city,
            "years": [uncertainty_record(item["days"], 2024), uncertainty_record(item["days"], 2025)],
        })

    return {
        "metadata": {
            "generatedAt": supply["metadata"].get("generatedAt"),
            "startDate": supply["metadata"].get("startDate"),
            "endDate": supply["metadata"].get("endDate"),
            "source": "committed two-year supply-demand and ERA5 replay",
            "method": "经验分位数校准，城市间 min-max 映射到 0.15—0.95",
            "uncertainty": "逐日经验 P05—P95 区间，不等同于概率预测区间",
        },
        "factorCalibration": {"definitions": FACTOR_DEFINITIONS, "cities": cities},
        "uncertainty": {
            "province": [uncertainty_record(province_daily, 2024), uncertainty_record(province_daily, 2025)],
            "cities": city_uncertainty,
        },
    }


def update_integrity_artifacts(payload: dict) -> None:
    def write_json(path: Path, value: dict) -> None:
        path.write_bytes((json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))

    write_json(OUTPUT_FILE, payload)
    checksum_file = ROOT / "data_pipeline" / "checksums.json"
    checksums = json.loads(checksum_file.read_text(encoding="utf-8"))
    digest = hashlib.sha256(OUTPUT_FILE.read_bytes()).hexdigest()
    checksums[OUTPUT_FILE.name] = {"bytes": OUTPUT_FILE.stat().st_size, "sha256": digest}
    write_json(checksum_file, checksums)

    manifest_file = ROOT / "data_pipeline" / "collection-manifest.json"
    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    if "public/data/model-evaluation.json" not in manifest["outputs"]:
        manifest["outputs"].append("public/data/model-evaluation.json")
    manifest["checksums"] = checksums
    write_json(manifest_file, manifest)


def main() -> None:
    supply, weather = load_inputs()
    payload = build_evaluation(supply, weather)
    update_integrity_artifacts(payload)
    print(f"wrote {OUTPUT_FILE.relative_to(ROOT)} for {len(payload['factorCalibration']['cities'])} cities")


if __name__ == "__main__":
    main()
