using System;
using System.IO;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.WebUI;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class TaskStateTests
    {
        private static TaskState S(string mode, bool armed = true, bool air = true, int ms = -1, int wp = 3, int count = 10, bool paused = false, string verb = null)
        {
            return TaskState.Of(mode, armed, air, ms, wp, count, paused, verb);
        }

        [TestMethod]
        public void MissionStates()
        {
            Assert.AreEqual("EXECUTING WP 3/9", S("Auto").Text);
            Assert.AreEqual(TaskStateKind.Paused, S("AUTO", ms: TaskState.MsPaused).Kind);
            Assert.AreEqual("PAUSED at WP 3", S("AUTO", paused: true).Text);
            Assert.AreEqual(TaskStateKind.Complete, S("AUTO", ms: TaskState.MsComplete).Kind);
            Assert.AreEqual(TaskStateKind.Ready, S("AUTO", air: false).Kind);
            Assert.AreEqual(TaskGroup.Mission, S("AUTO").Group);
        }

        [TestMethod]
        public void OffMissionRecoveryGround()
        {
            Assert.AreEqual(TaskStateKind.GoingTo, S("GUIDED").Kind);
            Assert.AreEqual(TaskStateKind.Orbiting, S("GUIDED", verb: "orbit").Kind);
            Assert.AreEqual(TaskStateKind.Holding, S("GUIDED", paused: true).Kind);
            Assert.AreEqual(TaskStateKind.Holding, S("Brake").Kind);
            Assert.AreEqual(TaskStateKind.Orbiting, S("Circle").Kind);
            Assert.AreEqual(TaskStateKind.Returning, S("RTL").Kind);
            Assert.AreEqual(TaskStateKind.Returning, S("QRTL", armed: false).Kind); // a return beats disarmed
            Assert.AreEqual(TaskStateKind.Landing, S("QLAND").Kind);
            Assert.AreEqual(TaskStateKind.Safe, S("Stabilize", armed: false).Kind);
            Assert.AreEqual("MANUAL · FBWA", S("FBWA").Text);
            Assert.AreEqual(TaskGroup.Recovery, S("RTL").Group);
            Assert.AreEqual(TaskGroup.OffMission, S("LOITER").Group);
        }

        [TestMethod]
        public void CommandTrackStages()
        {
            var t0 = new DateTime(2026, 1, 1);
            var c = CommandTrack.Sent("return", "RTL", t0);
            Assert.AreEqual("sent", c.Stage(t0.AddSeconds(1)));
            c.Observe(TaskStateKind.Executing);
            Assert.AreEqual("sent", c.Stage(t0.AddSeconds(2)));
            c.Observe(TaskStateKind.Returning);
            Assert.AreEqual("effect", c.Stage(t0.AddSeconds(3)));
            Assert.AreEqual(true, c.Accepted);

            var late = CommandTrack.Sent("goto", "GOTO", t0);
            late.Accepted = true;
            Assert.AreEqual("accepted", late.Stage(t0.AddSeconds(5)));
            Assert.AreEqual("late", late.Stage(t0.AddSeconds(20)));

            var alt = CommandTrack.Sent("alt", "ALT", t0);
            alt.Accepted = true;
            Assert.AreEqual("accepted", alt.Stage(t0.AddSeconds(30)));

            var bad = CommandTrack.Sent("pause", "PAUSE", t0);
            bad.Accepted = false;
            bad.Observe(TaskStateKind.Paused);
            Assert.AreEqual("failed", bad.Stage(t0.AddSeconds(1)));
        }

        [TestMethod]
        public void BoresightFollowsYawAndPitch()
        {
            double lat, lon;
            // 100 m above flat ground, 45° down, heading east: the point is 100 m east
            CameraView.Boresight(38.0, 23.0, 200, 100, 90, -45, 5000, out lat, out lon);
            Assert.AreEqual(38.0, lat, 1e-6);
            Assert.AreEqual(100, Viewshed.DistanceM(38.0, 23.0, lat, lon), 1.5);
            // level camera: maximum range, north
            CameraView.Boresight(38.0, 23.0, 200, 100, 0, 0, 3000, out lat, out lon);
            Assert.AreEqual(3000, Viewshed.DistanceM(38.0, 23.0, lat, lon), 5);
            Assert.IsTrue(lat > 38.0);
        }

        [TestMethod]
        public void TileStoreHelpers()
        {
            Assert.AreEqual(0, TileStore.MbtilesRow(0, 0));
            Assert.AreEqual(5, TileStore.MbtilesRow(3, 2));
            Assert.AreEqual("evil", TileStore.SafeName("../ev\\il"));
            Assert.AreEqual(".jpg", TileStore.ExtOf(new byte[] { 0xFF, 0xD8, 0, 0 }));

            var root = Path.Combine(Path.GetTempPath(), "opsgcs-tiles-" + Guid.NewGuid().ToString("N"));
            try
            {
                Directory.CreateDirectory(Path.Combine(root, "sat", "12", "2345"));
                File.WriteAllBytes(Path.Combine(root, "sat", "12", "2345", "1567.png"), new byte[] { 0x89, 0x50, 1, 2 });
                Assert.IsTrue(TileStore.IsZxyTree(Path.Combine(root, "sat")));
                Assert.IsFalse(TileStore.IsZxyTree(root));

                var st = new TileStore();
                st.Set(root, "dir:sat", true);
                Assert.AreEqual(1, st.Scan().Count);
                Assert.AreEqual(4, st.GetOffline(12, 2345, 1567).Length);
                Assert.IsNull(st.GetOffline(12, 2345, 1568));

                st.SaveCached("esri-img", 3, 4, 5, new byte[] { 0xFF, 0xD8, 9, 9 });
                Assert.IsNotNull(st.GetCached("esri-img", 3, 4, 5));
                Assert.AreEqual(2, st.Scan().Count); // the cache subfolder is an offline source too
            }
            finally
            {
                Directory.Delete(root, true);
            }
        }
    }
}
