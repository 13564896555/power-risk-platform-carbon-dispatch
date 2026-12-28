"""Verify committed two-year data artifacts without network access."""
from __future__ import annotations

import csv
import gzip
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "public" / "data"
CHECKSUM_FILE = ROOT / "data_pipeline" / "checksums.json"
MANIFEST_FILE = ROOT / "data_pipeline" / "collection-manifest.json"
VALIDATION_FILE = DATA_DIR / "two-year-validation.json"
EVALUATION_FILE = DATA_DIR / "model-evaluation.json"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify() -> None:
    checksums = json.loads(CHECKSUM_FILE.read_text(encoding="utf-8"))
    manifest = json.loads(MANIFEST_FILE.read_text(encoding="utf-8"))
    validation = json.loads(VALIDATION_FILE.read_text(encoding="utf-8"))
    evaluation = json.loads(EVALUATION_FILE.read_text(encoding="utf-8"))

    failures: list[str] = []
    for name, expected in checksums.items():
        path = DATA_DIR / name
        if not path.exists():
            failures.append(f"missing: {path}")
            continue
        actual_size = path.stat().st_size
        actual_hash = sha256(path)
        if actual_size != expected["bytes"]:
            failures.append(f"size mismatch: {name} {actual_size} != {expected['bytes']}")
        if actual_hash != expected["sha256"]:
            failures.append(f"sha256 mismatch: {name}")

    expected_hours = int(manifest["recordCounts"]["hourly"])
    for name in ("two-year-hourly-supply-demand.csv.gz", "two-year-hourly-weather.csv.gz"):
        path = DATA_DIR / name
        if not path.exists():
            continue
        with gzip.open(path, "rt", encoding="utf-8", newline="") as handle:
            rows = csv.reader(handle)
            next(rows, None)
            count = sum(1 for _ in rows)
        if count != expected_hours:
            failures.append(f"row count mismatch: {name} {count} != {expected_hours}")

    if validation["metadata"]["sourceModel"] != "era5":
        failures.append("validation sourceModel is not era5")
    hard_metrics = [item for item in validation["metrics"] if item.get("severity") == "hard"]
    expected_hard_checks = 6
    if len(hard_metrics) != expected_hard_checks:
        failures.append(f"hard metric count is {len(hard_metrics)}, expected {expected_hard_checks}")
    if not all(item.get("pass") is True for item in hard_metrics):
        failures.append("one or more hard validation metrics failed")

    calibrated_cities = evaluation.get("factorCalibration", {}).get("cities", [])
    if len(calibrated_cities) != int(manifest["recordCounts"]["cities"]):
        failures.append("factor calibration city count mismatch")
    for city in calibrated_cities:
        factors = city.get("factors", [])
        if len(factors) != 6:
            failures.append(f"factor count mismatch: {city.get('city')}")
        if any(not 0.15 <= float(item.get("weight", -1)) <= 0.95 for item in factors):
            failures.append(f"factor weight out of range: {city.get('city')}")
    province_uncertainty = evaluation.get("uncertainty", {}).get("province", [])
    if {item.get("year") for item in province_uncertainty} != {2024, 2025}:
        failures.append("province uncertainty must cover 2024 and 2025")

    if failures:
        raise SystemExit("\n".join(failures))

    print(
        f"verified {expected_hours:,} hourly rows, "
        f"{len(hard_metrics)}/{expected_hard_checks} hard checks, "
        f"source={validation['metadata']['sourceModel']}"
    )


if __name__ == "__main__":
    verify()
