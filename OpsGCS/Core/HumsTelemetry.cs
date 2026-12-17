using System;
using System.Collections.Generic;
using System.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// HUMS inputs already exposed by Mission Planner's ArduPilot telemetry. This is a current
    /// snapshot, not an airframe life or maintenance record.
    /// </summary>
    public class HumsTelemetryReport
    {
        public bool Available { get; internal set; }
        public double? BatteryUsedMah { get; internal set; }
        public long[] VibrationClips { get; internal set; }
        public List<HealthItem> Signals { get; internal set; } = new List<HealthItem>();
        public List<HealthItem> Findings { get; internal set; } = new List<HealthItem>();
    }

    public static class HumsTelemetry
    {
        private static readonly string[] SignalKeys = { "BATT", "EKF", "VIBE" };

        /// <summary>
        /// Builds an advisory PLAN view from the existing BATT, EKF and VIBE health bands,
        /// battery consumed mAh, and ArduPilot vibration clipping counters.
        /// </summary>
        public static HumsTelemetryReport Build(VehicleSnapshot snapshot, IEnumerable<HealthItem> health)
        {
            var report = new HumsTelemetryReport
            {
                Available = snapshot != null && snapshot.Connected,
                VibrationClips = new[] { 0L, 0L, 0L }
            };
            if (!report.Available)
                return report;

            if (snapshot.BatteryUsedMah >= 0 && !double.IsNaN(snapshot.BatteryUsedMah) && !double.IsInfinity(snapshot.BatteryUsedMah))
                report.BatteryUsedMah = snapshot.BatteryUsedMah;

            report.VibrationClips = new[]
            {
                Math.Max(0L, snapshot.VibeClip0),
                Math.Max(0L, snapshot.VibeClip1),
                Math.Max(0L, snapshot.VibeClip2)
            };

            var signals = (health ?? Enumerable.Empty<HealthItem>())
                .Where(h => h != null && SignalKeys.Contains(h.Key, StringComparer.OrdinalIgnoreCase))
                .ToList();
            report.Signals = signals;
            report.Findings = signals.Where(h => h.Level == HealthLevel.Caution || h.Level == HealthLevel.Warning).ToList();

            if (report.VibrationClips.Sum() > 0)
            {
                report.Findings.Add(new HealthItem("VIBE_CLIP", HealthLevel.Caution,
                    report.VibrationClips.Sum().ToString(),
                    string.Format("X {0}, Y {1}, Z {2} clipping events", report.VibrationClips[0], report.VibrationClips[1], report.VibrationClips[2])));
            }

            return report;
        }
    }
}
