using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class BatteryPctTests
    {
        [TestMethod]
        public void ReportedPercentPassesThrough()
        {
            Assert.AreEqual(48, BatteryPct.Resolve(48, 3300, 1700));
            Assert.AreEqual(100, BatteryPct.Resolve(100, null, 0));
        }

        [TestMethod]
        public void ZeroWithoutCapacityIsUnknown()
        {
            Assert.AreEqual(-1, BatteryPct.Resolve(0, null, 0));
            Assert.AreEqual(-1, BatteryPct.Resolve(0, 0, 0));
        }

        [TestMethod]
        public void ZeroWithCapacityLeftIsUnknown()
        {
            Assert.AreEqual(-1, BatteryPct.Resolve(0, 3300, 120));
        }

        [TestMethod]
        public void ZeroWithCapacitySpentIsEmpty()
        {
            Assert.AreEqual(0, BatteryPct.Resolve(0, 3300, 3300));
            Assert.AreEqual(0, BatteryPct.Resolve(0, 3300, 3100));
        }
    }
}
