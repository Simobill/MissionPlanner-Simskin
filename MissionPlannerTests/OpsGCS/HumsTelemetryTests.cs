using System.Collections.Generic;
using System.Linq;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class HumsTelemetryTests
    {
        private static VehicleSnapshot Connected()
        {
            return new VehicleSnapshot { Connected = true, BatteryUsedMah = 4321, VibeClip0 = 0, VibeClip1 = 0, VibeClip2 = 0 };
        }

        private static List<HealthItem> HealthySignals()
        {
            return new List<HealthItem>
            {
                new HealthItem("BATT", HealthLevel.Ok, "82%", "23.9 V, 8.0 A"),
                new HealthItem("EKF", HealthLevel.Ok, "0.12", "Max EKF variance ratio"),
                new HealthItem("VIBE", HealthLevel.Ok, "14", "X 8 Y 9 Z 14 m/s²"),
                new HealthItem("LINK", HealthLevel.Warning, "LOST", "No packets")
            };
        }

        [TestMethod]
        public void HealthyTelemetryIsAvailableAndKeepsUsageReadings()
        {
            var report = HumsTelemetry.Build(Connected(), HealthySignals());

            Assert.IsTrue(report.Available);
            Assert.AreEqual(4321, report.BatteryUsedMah.Value, 0.1);
            Assert.AreEqual(3, report.Signals.Count);
            Assert.AreEqual(0, report.Findings.Count); // LINK is covered by the normal PLAN target check.
        }

        [TestMethod]
        public void HealthBandsAndVibrationClipsBecomeAdvisoryFindings()
        {
            var snapshot = Connected();
            snapshot.VibeClip1 = 2;
            var health = HealthySignals();
            health[0] = new HealthItem("BATT", HealthLevel.Warning, "14%", "21.0 V, 12.0 A");

            var report = HumsTelemetry.Build(snapshot, health);

            Assert.AreEqual(2, report.Findings.Count);
            Assert.IsTrue(report.Findings.Any(h => h.Key == "BATT" && h.Level == HealthLevel.Warning));
            var clipping = report.Findings.Single(h => h.Key == "VIBE_CLIP");
            Assert.AreEqual(HealthLevel.Caution, clipping.Level);
            Assert.AreEqual("2", clipping.Value);
            Assert.IsTrue(clipping.Detail.Contains("Y 2"));
        }

        [TestMethod]
        public void DisconnectedSnapshotDoesNotReportStaleTelemetry()
        {
            var snapshot = Connected();
            snapshot.Connected = false;

            var report = HumsTelemetry.Build(snapshot, HealthySignals());

            Assert.IsFalse(report.Available);
            Assert.IsNull(report.BatteryUsedMah);
            Assert.AreEqual(0, report.Signals.Count);
            Assert.AreEqual(0, report.Findings.Count);
        }
    }
}
