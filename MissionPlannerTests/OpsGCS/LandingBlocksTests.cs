using System;
using System.Collections.Generic;
using System.Linq;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    /// <summary>
    /// The landing blocks. These figures are also the reference for Web/landing.js (tools/landing-check.js runs the same
    /// cases in node): change both together.
    /// </summary>
    [TestClass]
    public class LandingBlocksTests
    {
        private static LandingSite Site(double hdg = 270)
        {
            return new LandingSite { Lat = 38.0, Lon = 23.0, HeadingDeg = hdg };
        }

        private static List<int> Cmds(LandingBlock b)
        {
            return b.Items.Select(x => x.Cmd).ToList();
        }

        [TestMethod]
        public void FixedWingDefaults()
        {
            var b = LandingBlocks.Build("fw", Site(), new LandingProfile());
            CollectionAssert.AreEqual(new[] { 189, 31, 16, 21 }, Cmds(b));
            Assert.AreEqual(80, b.RadiusM, 1e-6);          // WP_LOITER_RAD wins over 20 m/s at 30° (70.6 m)
            Assert.AreEqual(16, b.ApproachMs, 1e-6);       // 80 % of cruise
            Assert.AreEqual(400, b.FinalM, 1e-6);
            Assert.AreEqual(35, b.FinalAltM, 1e-6);        // 400 m · tan 5°
            Assert.AreEqual(700, b.PatternM, 1e-6);        // + max(300, 3R) rounded up to 50 m
            Assert.AreEqual(61, b.PatternAltM, 1e-6);
            Assert.AreEqual(5.0, b.GlideDeg, 0.05);
            var land = b.Items[3];
            Assert.AreEqual(30, land.P1, 1e-9);            // abort altitude
            Assert.AreEqual(80, b.Items[1].P2, 1e-9);      // loiter radius
            Assert.AreEqual(1, b.Items[1].P4, 1e-9);       // leave on the tangent
        }

        [TestMethod]
        public void FixedWingTwentyKiloPlane()
        {
            // the 20 kg plane: cruise 22, TECS_LAND_ARSPD 17, ROLL_LIMIT_DEG 45 (planned at 30°), WP_LOITER_RAD 80
            var p = LandingProfile.FromParams(new Dictionary<string, double>
            {
                ["AIRSPEED_CRUISE"] = 22, ["TECS_LAND_ARSPD"] = 17, ["ROLL_LIMIT_DEG"] = 45, ["WP_LOITER_RAD"] = -80
            }, "fw");
            var b = LandingBlocks.Build("fw", Site(), p);
            Assert.AreEqual(85.45, b.RadiusM, 0.05);       // 22² / (9.81 · tan 30°)
            Assert.AreEqual(450, b.FinalM, 1e-6);          // 25 s at 17 m/s = 425, up to 450
            Assert.AreEqual(39, b.FinalAltM, 1e-6);
            Assert.AreEqual(750, b.PatternM, 1e-6);
            Assert.AreEqual(65, b.PatternAltM, 1e-6);
        }

        [TestMethod]
        public void ApproachLiesDownwindOnTheLandingLine()
        {
            // landing heading 270 (west): the final WP and the pattern are east of the touchdown, on the same latitude
            var b = LandingBlocks.Build("fw", Site(270), new LandingProfile());
            LandingItem start = b.Items[0], fin = b.Items[2], td = b.Items[3];
            Assert.IsTrue(fin.Lon > td.Lon && start.Lon > fin.Lon);
            Assert.AreEqual(td.Lat, fin.Lat, 1e-5);
            Assert.AreEqual(400, FlightActions.DistanceM(fin.Lat, fin.Lon, td.Lat, td.Lon), 2);
            Assert.AreEqual(700, FlightActions.DistanceM(start.Lat, start.Lon, td.Lat, td.Lon), 3);
            // DO_LAND_START sits where the block starts, so "nearest DO_LAND_START" picks the right block
            Assert.AreEqual(b.Items[1].Lat, start.Lat, 1e-12);
            Assert.AreEqual(b.Items[1].Lon, start.Lon, 1e-12);
        }

        [TestMethod]
        public void HeightsFollowTheSiteGround()
        {
            var s = Site();
            s.GroundRelM = 12;   // the field is 12 m above home
            var b = LandingBlocks.Build("fw", s, new LandingProfile());
            Assert.AreEqual(12, b.Items[3].Alt, 1e-9);
            Assert.AreEqual(47, b.Items[2].Alt, 1e-9);
            Assert.AreEqual(73, b.Items[1].Alt, 1e-9);
        }

        [TestMethod]
        public void QuadPlaneEntersIntoTheWindAndLandsVertically()
        {
            var b = LandingBlocks.Build("quad", Site(0), new LandingProfile());
            CollectionAssert.AreEqual(new[] { 189, 16, 85 }, Cmds(b));
            Assert.AreEqual(300, b.FinalM, 1e-6);          // 20²/(2·2) + 10 s = 300
            Assert.AreEqual(40, b.FinalAltM, 1e-6);
            Assert.IsTrue(b.Items[1].Lat < b.Items[2].Lat, "heading north: the entry is south of the pad");
            var fast = LandingBlocks.Build("quad", Site(0), new LandingProfile { CruiseMs = 25, QTransDecel = 1, QRtlAltM = 40 });
            Assert.AreEqual(600, fast.FinalM, 1e-6);       // 625/2 + 250 = 562.5, up to 600
            Assert.AreEqual(50, fast.FinalAltM, 1e-6);     // at least Q_RTL_ALT + 10
        }

        [TestMethod]
        public void CopterStopsOverThePadThenLands()
        {
            var b = LandingBlocks.Build("copter", Site(), new LandingProfile { PrecisionLand = true });
            CollectionAssert.AreEqual(new[] { 189, 16, 21 }, Cmds(b));
            Assert.AreEqual(20, b.Items[1].Alt, 1e-9);
            Assert.AreEqual(2, b.Items[1].P1, 1e-9);
            Assert.AreEqual(1, b.Items[2].P2, 1e-9);
            Assert.IsTrue(b.Items.All(x => Math.Abs(x.Lat - 38) < 1e-12 && Math.Abs(x.Lon - 23) < 1e-12));
            Assert.AreEqual(0, LandingBlocks.Build("copter", Site(), new LandingProfile()).Items[2].P2, 1e-9);
        }

        [TestMethod]
        public void SurfaceVehiclesSlowAndStopWithoutLandStart()
        {
            foreach (var af in new[] { "rover", "boat" })
            {
                var b = LandingBlocks.Build(af, Site(90), new LandingProfile());
                CollectionAssert.AreEqual(new[] { 178, 16, 16 }, Cmds(b));
                Assert.AreEqual(1.5, b.Items[0].P2, 1e-9);
                Assert.AreEqual(30, FlightActions.DistanceM(b.Items[1].Lat, b.Items[1].Lon, 38, 23), 0.5);
                Assert.IsFalse(LandingBlocks.Flies(af));
            }
        }

        [TestMethod]
        public void RefusesNoSiteOrAirframe()
        {
            Assert.ThrowsException<ArgumentException>(() => LandingBlocks.Build("fw", new LandingSite(), new LandingProfile()));
            Assert.ThrowsException<ArgumentException>(() => LandingBlocks.Build("heli?", Site(), new LandingProfile()));
        }

        [TestMethod]
        public void HeadingIntoTheWindElseAsItComesIn()
        {
            Assert.AreEqual(250, LandingBlocks.Heading(250, 6, 90), 1e-9);
            Assert.AreEqual(90, LandingBlocks.Heading(250, 1, 90), 1e-9);    // calm: as it comes in
            Assert.AreEqual(90, LandingBlocks.Heading(null, null, 450), 1e-9);
        }

        [TestMethod]
        public void TerrainCheck()
        {
            var b = LandingBlocks.Build("fw", Site(), new LandingProfile());
            string why;
            Func<double, double, double?> flat = (la, lo) => 100;
            Assert.IsTrue(LandingBlocks.TerrainClear(b, 100, 100, 30, flat, out why), why);
            // a 40 m hill under the pattern circle
            Func<double, double, double?> hill = (la, lo) => lo > 23.0075 ? 140 : 100;
            Assert.IsFalse(LandingBlocks.TerrainClear(b, 100, 100, 30, hill, out why));
            Assert.IsTrue(why.Contains("pattern"), why);
            // a 25 m ridge 300 m out, under the final (planned ~26 m there)
            Func<double, double, double?> ridge = (la, lo) => lo > 23.0032 && lo < 23.0036 ? 125 : 100;
            Assert.IsFalse(LandingBlocks.TerrainClear(b, 100, 100, 30, ridge, out why));
            Assert.IsTrue(why.Contains("approach"), why);
            Func<double, double, double?> none = (la, lo) => null;
            Assert.IsFalse(LandingBlocks.TerrainClear(b, 100, 100, 30, none, out why));
        }

        [TestMethod]
        public void OrderPrimaryThenAlternates()
        {
            // TAKEOFF, WP, [primary: DO_LAND_START LOITER_TO_ALT WP LAND], [alternate: DO_LAND_START LOITER_TO_ALT WP LAND]
            Assert.AreEqual(0, LandingBlocks.Unreachable(new[] { 22, 16, 189, 31, 16, 21, 189, 31, 16, 21 }).Count);
            // a waypoint left after the landing, outside any block, is never flown
            CollectionAssert.AreEqual(new[] { 7 }, LandingBlocks.Unreachable(new[] { 22, 16, 189, 31, 16, 21, 16 }));
            // an alternate without its DO_LAND_START is unreachable too
            CollectionAssert.AreEqual(new[] { 7, 8 }, LandingBlocks.Unreachable(new[] { 22, 16, 189, 31, 16, 21, 16, 21 }));
            Assert.AreEqual(0, LandingBlocks.Unreachable(new[] { 22, 16, 20 }).Count);
        }
    }
}
