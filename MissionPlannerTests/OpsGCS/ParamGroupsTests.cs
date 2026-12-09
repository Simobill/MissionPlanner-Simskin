using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class ParamGroupsTests
    {
        [TestMethod]
        public void LongestPrefixWins()
        {
            Assert.AreEqual("Radio control", ParamGroups.Of("RC1_MIN"));
            Assert.AreEqual("Radio control", ParamGroups.Of("RCMAP_ROLL"));
            Assert.AreEqual("Rover control", ParamGroups.Of("ATC_STR_RAT_P"));
            Assert.AreEqual("Multirotor control", ParamGroups.Of("ATC_RAT_RLL_P"));
            Assert.AreEqual("Navigation and mission", ParamGroups.Of("WP_SPEED"));
            Assert.AreEqual("VTOL (QuadPlane)", ParamGroups.Of("Q_ENABLE"));
            Assert.AreEqual("Arming and failsafe", ParamGroups.Of("FS_LONG_TIMEOUT"));
            Assert.AreEqual("Battery and power", ParamGroups.Of("BATT_CAPACITY"));
            Assert.AreEqual(ParamGroups.Other, ParamGroups.Of("ZZZ_UNKNOWN"));
            Assert.AreEqual(ParamGroups.Other, ParamGroups.Of(null));
        }

        [TestMethod]
        public void ChecksRangeAndOptions()
        {
            Assert.IsNull(ParamGroups.Check(5, "0 10", ""));
            Assert.IsNotNull(ParamGroups.Check(11, "0 10", ""));
            Assert.IsNull(ParamGroups.Check(1, "", "0:Disabled,1:Enabled"));
            Assert.IsNotNull(ParamGroups.Check(2, "", "0:Disabled,1:Enabled"));
            Assert.IsNull(ParamGroups.Check(123.4, null, null));
            Assert.IsNotNull(ParamGroups.Check(double.NaN, null, null));
        }
    }
}
