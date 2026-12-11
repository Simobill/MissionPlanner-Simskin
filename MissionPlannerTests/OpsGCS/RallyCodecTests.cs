using System;
using MissionPlanner.OpsGCS.WebUI;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class RallyCodecTests
    {
        [TestMethod]
        public void RallyRoundTrip()
        {
            var items = FenceCodec.BuildRally(JArray.Parse("[{lat:38.1, lon:23.5, alt:120, name:'R1'}, {lat:38.2, lon:23.6}]"));
            Assert.AreEqual(2, items.Count);
            Assert.AreEqual((ushort)MAVLink.MAV_CMD.RALLY_POINT, items[0].id);
            Assert.AreEqual(120f, items[0].alt);
            Assert.AreEqual(100f, items[1].alt);   // default rally altitude
            var back = FenceCodec.RallyToZones(items);
            Assert.AreEqual(2, back.Count);
            Assert.AreEqual("rally", (string)back[0]["kind"]);
            Assert.AreEqual(38.2, (double)back[1]["lat"], 1e-9);
        }

        [TestMethod]
        [ExpectedException(typeof(ArgumentException))]
        public void RallyWithoutPositionIsRefused()
        {
            FenceCodec.BuildRally(JArray.Parse("[{alt:100}]"));
        }
    }
}
