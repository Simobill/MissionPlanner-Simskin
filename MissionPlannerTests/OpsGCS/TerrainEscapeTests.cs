using System;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class TerrainEscapeTests
    {
        [TestMethod]
        public void RadiusFollowsSpeedAndBank()
        {
            // 22 m/s at 45°: 22² / 9.81 = 49.3 m, +20 % = 59.2 m
            Assert.AreEqual(59.2, TerrainEscape.RadiusM(22, 45), 0.5);
            // a steeper bank makes the circle tighter, a faster aircraft makes it wider; never under 30 m
            Assert.IsTrue(TerrainEscape.RadiusM(22, 60) < TerrainEscape.RadiusM(22, 30));
            Assert.IsTrue(TerrainEscape.RadiusM(40, 45) > TerrainEscape.RadiusM(22, 45));
            Assert.AreEqual(30, TerrainEscape.RadiusM(5, 45), 1e-9);
        }

        [TestMethod]
        public void PicksTheClearSide()
        {
            // heading north at 38.0, 23.0; a 500 m ridge east of 23.0005 (about 44 m): the circle must go west
            Func<double, double, double?> ridgeEast = (la, lo) => lo > 23.0005 ? 500 : 100;
            double cla, clo, r;
            Assert.IsTrue(TerrainEscape.Circle(38.0, 23.0, 300, 0, 22, 45, 30, ridgeEast, out cla, out clo, out r));
            Assert.IsTrue(clo < 23.0, "centre should be west of the track");
            Assert.AreEqual(59.2, r, 0.5);
        }

        [TestMethod]
        public void NoClearCircleMeansHold()
        {
            Func<double, double, double?> high = (la, lo) => 290;   // everything within 10 m of the aircraft
            double cla, clo, r;
            Assert.IsFalse(TerrainEscape.Circle(38.0, 23.0, 300, 0, 22, 45, 30, high, out cla, out clo, out r));
            Func<double, double, double?> none = (la, lo) => null;   // no terrain data: not proven clear
            Assert.IsFalse(TerrainEscape.Circle(38.0, 23.0, 300, 0, 22, 45, 30, none, out cla, out clo, out r));
        }

        [TestMethod]
        public void EscapeIsPerVehicle()
        {
            var t = new TerrainWarnConfig();
            Assert.IsFalse(t.EscapeFor(1), "off by default");
            t.EscapeSysids = "1, 3";
            Assert.IsTrue(t.EscapeFor(1));
            Assert.IsFalse(t.EscapeFor(2));
            Assert.IsTrue(t.EscapeFor(3));
            t.EscapeSysids = "*";
            Assert.IsTrue(t.EscapeFor(42));
            var c = OpsPrefs.Clean(new TerrainWarnConfig { EscapeSysids = "1;rm -rf", EscapeDelaySec = 0 });
            Assert.AreEqual(2, c.EscapeDelaySec, 1e-9);
            Assert.IsTrue(c.EscapeFor(1));
        }
    }
}
