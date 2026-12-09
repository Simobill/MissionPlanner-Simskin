using System;
using System.IO;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class OpsPrefsTests
    {
        [TestMethod]
        public void SaveAndApplyRoundTrip()
        {
            var dir = Path.Combine(Path.GetTempPath(), "opsgcs-prefs-" + Guid.NewGuid().ToString("N"));
            try
            {
                var a = new OpsConfig();
                a.Camera.FovDeg = 42;
                a.Camera.SpecsEntered = true;
                a.Terrain.ClearanceM = 50;
                a.Terrain.Enabled = false;
                Assert.IsNull(OpsPrefs.Save(a, dir));
                var b = new OpsConfig();
                Assert.IsTrue(OpsPrefs.Apply(b, dir));
                Assert.AreEqual(42, b.Camera.FovDeg, 1e-9);
                Assert.IsTrue(b.Camera.SpecsEntered);
                Assert.AreEqual(50, b.Terrain.ClearanceM, 1e-9);
                Assert.IsFalse(b.Terrain.Enabled);
                Assert.IsFalse(OpsPrefs.Apply(new OpsConfig(), Path.Combine(dir, "none")));
            }
            finally
            {
                if (Directory.Exists(dir))
                    Directory.Delete(dir, true);
            }
        }

        [TestMethod]
        public void FiguresAreKeptInRange()
        {
            Assert.AreEqual(170, OpsPrefs.Clean(new CameraConfig { FovDeg = 500 }).FovDeg, 1e-9);
            Assert.AreEqual(60, OpsPrefs.Clean(new CameraConfig { FovDeg = double.NaN }).FovDeg, 1e-9);
            var t = OpsPrefs.Clean(new TerrainWarnConfig { LookaheadSec = 10, WarnSec = 40 });
            Assert.AreEqual(10, t.WarnSec, 1e-9);   // never longer than the look-ahead
            Assert.AreEqual(50, OpsPrefs.CleanRate(80));
            Assert.AreEqual(0, OpsPrefs.CleanRate(-3));
            Assert.AreEqual(1, OpsPrefs.CleanGcsId(0));
            Assert.AreEqual(255, OpsPrefs.CleanGcsId(300));
        }
    }
}
