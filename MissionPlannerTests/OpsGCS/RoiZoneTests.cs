using System;
using System.IO;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class RoiZoneTests
    {
        [TestMethod]
        public void RoiIsASharedPointAndNotAThreat()
        {
            Assert.IsTrue(ZoneKind.IsShared(ZoneKind.Roi));
            var roi = ZoneStore.FromJson(JObject.Parse("{id:'r', kind:'roi', shape:'point', name:'ROI 1', lat:38.05, lon:23.6}"));
            Assert.IsNotNull(roi);
            Assert.IsTrue(roi.IsPoint);
            Assert.IsNull(ZoneKind.AsAirThreat(roi));
        }

        [TestMethod]
        public void PointWithoutPositionIsRejected()
        {
            Assert.IsNull(ZoneStore.FromJson(JObject.Parse("{id:'r', kind:'roi', shape:'point'}")));
            Assert.IsNull(ZoneStore.FromJson(JObject.Parse("{id:'r', kind:'roi', shape:'point', lat:95, lon:23}")));
        }

        [TestMethod]
        public void StoreKeepsRois()
        {
            var dir = Path.Combine(Path.GetTempPath(), "opsgcs-roi-" + Guid.NewGuid().ToString("N"));
            try
            {
                var file = Path.Combine(dir, "zones.json");
                new ZoneStore(file).Save(JArray.Parse("[{id:'r', kind:'roi', shape:'point', name:'Bridge', lat:38.05, lon:23.6, notes:'n'}]"));
                var again = new ZoneStore(file);
                again.Load();
                Assert.AreEqual(1, again.Zones().Count);
                Assert.AreEqual(ZoneKind.Roi, again.Zones()[0].Kind);
                Assert.AreEqual("Bridge", again.Zones()[0].Name);
            }
            finally
            {
                if (Directory.Exists(dir))
                    Directory.Delete(dir, true);
            }
        }
    }
}
