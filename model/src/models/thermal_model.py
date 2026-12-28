"""火力发电研究基线与保供调度代理模型。

火电出力不由天气直接决定，而由装机容量、可用率、日内负荷形状和安全备用约束共同决定。
本文件提供两个层级的确定性计算。`calc_thermal_power_v2` 保持两年回放的固定日曲线，
保证历史归档可复现。`dispatch_thermal_with_reserve` 用于低碳情景沙盘，显式计算净负荷、
最低稳定出力和备用约束。两者都不是机组级 UC/OPF 结果，接入机组、线路和启停数据后可替换。
"""

# ========== 火电参数 (可配置, 默认典型值) ==========
THERMAL_CAPACITY = 4000.0   # 火电装机容量 (MW) — 合肥示例值, 后续替换真实值
AVAILABILITY = 0.90         # 可用率 (考虑检修、非计划停运)

# 24小时出力系数 (方案B日曲线): 按一天用电峰谷
# 索引0=0点, 1=1点, ... 23=23点
# 深夜低、早高峰(8-11)、晚高峰(18-22)高
HOURLY_OUTPUT_RATIO = [
    0.55, 0.50, 0.48, 0.48, 0.50, 0.55,   # 0-5点 深夜低谷
    0.62, 0.72, 0.85, 0.88, 0.86, 0.80,   # 6-11点 早高峰
    0.75, 0.72, 0.70, 0.72, 0.78, 0.85,   # 12-17点 白天腰荷
    0.92, 0.95, 0.90, 0.85, 0.78, 0.65,   # 18-23点 晚高峰回落
]

MIN_STABLE_RATIO = 0.35
DEFAULT_RESERVE_RATE = 0.12


def calc_thermal_available(capacity: float = THERMAL_CAPACITY,
                           availability: float = AVAILABILITY) -> float:
    """火电可用容量 (MW)

    P_avail = 装机容量 × 可用率
    """
    return capacity * availability


def calc_output_ratio(hour: int) -> float:
    """某小时的出力系数 (0~1, 方案B日曲线)

    hour: 0~23
    """
    hour = hour % 24
    return HOURLY_OUTPUT_RATIO[hour]


def calc_thermal_power_v2(hour: int, capacity: float = THERMAL_CAPACITY,
                          availability: float = AVAILABILITY) -> float:
    """火电实时出力 (MW) — 方案B

    P = 装机容量 × 可用率 × 出力系数(hour)
    火电按日曲线带基荷/腰荷, 不依赖负荷缺口。
    """
    p_avail = calc_thermal_available(capacity, availability)
    return p_avail * calc_output_ratio(hour)


def dispatch_thermal_with_reserve(
    load: float,
    renewable: float,
    capacity: float = THERMAL_CAPACITY,
    availability: float = AVAILABILITY,
    reserve_rate: float = DEFAULT_RESERVE_RATE,
) -> dict[str, float]:
    """按净负荷和备用率给出火电调度代理结果。

    `available` 是可用容量，`required` 是满足净负荷与备用后的需求。
    当所需出力超过可用容量时返回 `shortage`，便于前端把保供约束显式展示。
    """
    available = calc_thermal_available(capacity, availability)
    net_load = max(0.0, load - renewable)
    required = net_load * (1.0 + max(0.0, reserve_rate))
    minimum = available * MIN_STABLE_RATIO if net_load > 0 else 0.0
    output = min(available, max(minimum, net_load))
    return {
        'available': available,
        'net_load': net_load,
        'required': required,
        'output': output,
        'shortage': max(0.0, required - available),
    }


if __name__ == "__main__":
    import sys
    sys.stdout.reconfigure(encoding='utf-8')

    print(f"火电装机容量: {THERMAL_CAPACITY} MW")
    print(f"可用容量: {calc_thermal_available():.0f} MW (可用率{AVAILABILITY*100:.0f}%)")

    print("\n== 24小时实时出力曲线 (方案B) ==")
    for h in range(24):
        p = calc_thermal_power_v2(h)
        print(f"  {h:02d}:00  系数={calc_output_ratio(h):.2f}  出力={p:6.1f} MW")
