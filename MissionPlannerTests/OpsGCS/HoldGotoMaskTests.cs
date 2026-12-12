using System;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class HoldGotoMaskTests
    {
        [TestMethod]
        public void HoldModeByClass()
        {
            var plane = new[] { "Manual", "Auto", "Loiter", "QLoiter", "QHover", "RTL" };
            Assert.AreEqual("LOITER", HoldLogic.HoldMode(VehicleClass.Plane, "AUTO", 1, plane));
            Assert.AreEqual("QLOITER", HoldLogic.HoldMode(VehicleClass.Plane, "QHOVER", 1, plane));
            Assert.AreEqual("BRAKE", HoldLogic.HoldMode(VehicleClass.Copter, "AUTO", 2, new[] { "Loiter", "Brake", "Auto" }));
            Assert.AreEqual("LOITER", HoldLogic.HoldMode(VehicleClass.Copter, "AUTO", 2, new[] { "Loiter", "Auto" }));
            Assert.AreEqual("HOLD", HoldLogic.HoldMode(VehicleClass.Rover, "AUTO", 10, new[] { "Hold", "Loiter" }));
            Assert.AreEqual("LOITER", HoldLogic.HoldMode(VehicleClass.Rover, "AUTO", 11, new[] { "Hold", "Loiter" }));
            Assert.IsNull(HoldLogic.HoldMode(VehicleClass.Plane, "AUTO", 1, new[] { "Manual" }));
        }

        [TestMethod]
        public void PauseOnlyMissionOrGoto()
        {
            Assert.IsTrue(HoldLogic.CanPause("Auto", true));
            Assert.IsTrue(HoldLogic.CanPause("GUIDED", true));
            Assert.IsFalse(HoldLogic.CanPause("RTL", true));
            Assert.IsFalse(HoldLogic.CanPause("AUTO", false));
            Assert.IsTrue(HoldLogic.StillHeld("Brake", "BRAKE", true));
            Assert.IsFalse(HoldLogic.StillHeld("BRAKE", "LOITER", true));
        }

        [TestMethod]
        public void HoldLimit()
        {
            Assert.IsNull(HoldLogic.Expired(3, 10, 80, 30));
            StringAssert.StartsWith(HoldLogic.Expired(10.2, 10, 80, 30), "on hold 10 min");
            StringAssert.StartsWith(HoldLogic.Expired(1, 10, 25, 30), "battery 25%");
            Assert.IsNull(HoldLogic.Expired(500, 0, -1, 30)); // no limit, battery not reported
        }

        [TestMethod]
        public void MaskMarksHighGroundAndShadowBehindIt()
        {
            // flat 100 m, a 500 m ridge along longitude 23.50..23.52; vehicle at 23.40 flying at 300 m AMSL
            Func<double, double, double?> terr = (la, lo) => lo >= 23.50 && lo <= 23.52 ? 500 : 100;
            var m = GotoMask.Compute(terr, 37.9, 23.38, 38.1, 23.62, 38.0, 23.40, 300, 30, 24, 20);
            Func<double, char> at = lon => m[10 * 24 + (int)Math.Floor((lon - 23.38) / 0.01)];
            Assert.AreEqual('0', at(23.455)); // before the ridge
            Assert.AreEqual('2', at(23.505)); // the ridge itself
            Assert.AreEqual('1', at(23.585)); // clear ground behind it, but the straight line crosses it
        }

        [TestMethod]
        public void PathCheckLineAndRing()
        {
            Func<double, double, double?> terr = (la, lo) => lo >= 23.50 && lo <= 23.52 ? 500 : 100;
            string note;
            Assert.IsNull(GotoMask.PathCheck(terr, 38.0, 23.40, 38.0, 23.45, 300, 30, 0, out note));
            Assert.IsNull(note);
            StringAssert.Contains(GotoMask.PathCheck(terr, 38.0, 23.40, 38.0, 23.58, 300, 30, 0, out note), "along the way");
            StringAssert.Contains(GotoMask.PathCheck((la, lo) => Math.Abs(lo - 23.45) < 0.0001 ? 500 : 100, 38.0, 23.40, 38.0, 23.45, 300, 30, 0, out note), "at the point");
            // centre clear, but a 4.5 km ring reaches the ridge
            StringAssert.Contains(GotoMask.PathCheck(terr, 38.0, 23.40, 38.0, 23.46, 300, 30, 4500, out note), "orbit ring");
            Assert.IsNull(GotoMask.PathCheck((la, lo) => null, 38.0, 23.40, 38.0, 23.45, 300, 30, 0, out note));
            Assert.AreEqual("no terrain data: not checked", note);
        }

        [TestMethod]
        public void MaskUnknownTerrain()
        {
            var m = GotoMask.Compute((la, lo) => null, 0, 0, 1, 1, 0.5, 0.5, 100, 30, 8, 8);
            Assert.AreEqual(new string('9', 64), m);
        }
    }
}
