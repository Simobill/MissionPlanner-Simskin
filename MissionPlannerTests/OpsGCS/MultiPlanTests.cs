using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class MultiPlanTests
    {
        [TestMethod]
        public void SpreadKeepsNeighboursApart()
        {
            var one = MultiPlan.SpreadSlots(38, 23, 1, 100);
            Assert.AreEqual(38, one[0][0], 1e-12);
            foreach (var n in new[] { 2, 3, 6, 12 })
            {
                var s = MultiPlan.SpreadSlots(38, 23, n, 100);
                Assert.AreEqual(n, s.Count);
                for (var i = 0; i < n; i++)
                {
                    var j = (i + 1) % n;
                    Assert.IsTrue(Viewshed.DistanceM(s[i][0], s[i][1], s[j][0], s[j][1]) >= 99, "n=" + n);
                    Assert.AreEqual(MultiPlan.RingRadius(n, 100), Viewshed.DistanceM(38, 23, s[i][0], s[i][1]), 2);
                }
            }

            Assert.IsTrue(MultiPlan.SpreadSlots(38, 23, 2, 100)[0][0] > 38); // first slot due north
        }

        [TestMethod]
        public void StackAndStagger()
        {
            Assert.AreEqual(100, MultiPlan.StackAlt(100, 0, 15));
            Assert.AreEqual(130, MultiPlan.StackAlt(100, 2, 15));
            Assert.AreEqual(0, MultiPlan.StaggerSec(0, 60));
            Assert.AreEqual(180, MultiPlan.StaggerSec(3, 60));
        }
    }
}
