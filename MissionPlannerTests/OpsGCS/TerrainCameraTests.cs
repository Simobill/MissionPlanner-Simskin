using System;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class TerrainCameraTests
    {
        private static Func<double, double, double?> Flat(double h) { return (la, lo) => h; }

        // a 600 m wall north of latitude 38.01 (about 1.1 km north of 38.0)
        private static double? Wall(double la, double lo) { return la > 38.01 ? 600 : 100; }

        private static TerrainWarning.Input Plane(double altAmsl, double course, double gs, double climb, string mode = "AUTO")
        {
            return new TerrainWarning.Input { Armed = true, Lat = 38.0, Lon = 23.0, AltAmsl = altAmsl, CourseDeg = course, GroundSpeedMs = gs, ClimbMs = climb, Mode = mode, WasAirborne = true };
        }

        [TestMethod]
        public void LevelFlightTowardARidgeWarns()
        {
            // 300 m AMSL heading north at 22 m/s: the wall is ~1.1 km away, about 50 s; at 60 m/s about 19 s
            var cfg = new TerrainWarnConfig { LookaheadSec = 30, WarnSec = 15 };
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(Plane(300, 0, 22, 0), cfg, Wall).Level);
            var near = TerrainWarning.Evaluate(Plane(300, 0, 60, 0), cfg, Wall);
            Assert.AreEqual(TerrainLevel.Caution, near.Level);
            Assert.IsTrue(near.ContactSec > 15 && near.ContactSec <= 20);
            var close = TerrainWarning.Evaluate(Plane(300, 0, 100, 0), cfg, Wall);
            Assert.AreEqual(TerrainLevel.Warning, close.Level);
            // heading away from the wall: clear
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(Plane(300, 180, 100, 0), cfg, Wall).Level);
        }

        [TestMethod]
        public void DescentIntoFlatGroundWarnsLowClearanceCautions()
        {
            var cfg = new TerrainWarnConfig();
            // 100 m above flat ground, sinking 10 m/s: contact in 10 s
            var v = TerrainWarning.Evaluate(Plane(200, 90, 20, -10), cfg, Flat(100));
            Assert.AreEqual(TerrainLevel.Warning, v.Level);
            Assert.AreEqual(10, v.ContactSec.Value, 1e-9);
            // level at 20 m above the ground: clearance caution now
            Assert.AreEqual(TerrainLevel.Caution, TerrainWarning.Evaluate(Plane(120, 90, 20, 0), cfg, Flat(100)).Level);
            // a landing mode descends on purpose
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(Plane(200, 90, 20, -10, "QLAND"), cfg, Flat(100)).Level);
        }

        [TestMethod]
        public void StoppedAtGroundAfterFlightIsAPossibleImpact()
        {
            var cfg = new TerrainWarnConfig();
            var v = Plane(103, 0, 0, 0, "RTL");
            Assert.AreEqual(TerrainLevel.Impact, TerrainWarning.Evaluate(v, cfg, Flat(100)).Level);
            v.WasAirborne = false; // never flew: on the ground before take-off
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(v, cfg, Flat(100)).Level);
            v.WasAirborne = true; v.CanHover = true; // a copter hovering low
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(v, cfg, Flat(100)).Level);
            v.CanHover = false; v.Armed = false; // disarmed after landing
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(v, cfg, Flat(100)).Level);
        }

        [TestMethod]
        public void NoTerrainNoGroundVehicleNoWarning()
        {
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(Plane(200, 0, 20, -10), null, (la, lo) => null).Level);
            var rover = Plane(100, 0, 5, 0);
            rover.GroundVehicle = true;
            Assert.AreEqual(TerrainLevel.None, TerrainWarning.Evaluate(rover, null, Flat(100)).Level);
        }

        [TestMethod]
        public void CameraConeKeepsGroundAroundThePointOnly()
        {
            // vehicle 1000 m above flat ground, camera on a point 1000 m north: boresight 45 deg down
            double roiLat = 38.0 + 1000 / 111320.0;
            var vs = CameraView.Compute(38.0, 23.0, 1100, roiLat, 23.0, 100, 60, 15000, 0.07, Flat(100));
            Func<double, double, ViewshedCell> at = (northM, eastM) =>
            {
                var cell = (vs.East - vs.West) * 111320.0 * Math.Cos(38.0 * Math.PI / 180) / vs.Size;
                var c = vs.Size / 2;
                return vs.At(c - (int)Math.Round(northM / cell), c + (int)Math.Round(eastM / cell));
            };
            Assert.AreEqual(ViewshedCell.Visible, at(1000, 0));      // the point itself
            Assert.AreEqual(ViewshedCell.Visible, at(1000, 300));    // beside it, inside the 60 deg cone
            Assert.AreEqual(ViewshedCell.Outside, at(0, 0));         // straight below: 45 deg off the line
            Assert.AreEqual(ViewshedCell.Outside, at(-1000, 0));     // behind
            Assert.AreEqual(ViewshedCell.Outside, at(1000, 1500));   // far to the side
            Assert.IsTrue(vs.Visible > 0);
        }
    }
}
