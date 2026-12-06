using System;
using System.IO;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class EngineerPinTests
    {
        [TestMethod]
        public void UserPinSurvivesAFreshConfig()
        {
            var dir = Path.Combine(Path.GetTempPath(), "opsgcs-pin-" + Guid.NewGuid().ToString("N"));
            try
            {
                var a = new OpsConfig();
                Assert.IsFalse(a.EngineerModeAvailable);
                Assert.IsNotNull(a.SetUserPin(dir, "12"));          // too short
                Assert.IsNull(a.SetUserPin(dir, " 4711 "));
                Assert.IsTrue(a.CheckPin("4711"));

                var b = new OpsConfig();                            // a new build: empty PIN in opsgcs.json
                Assert.IsTrue(b.ApplyUserPin(dir));
                Assert.IsTrue(b.CheckPin("4711"));
                Assert.IsFalse(b.CheckPin("0000"));
                Assert.IsFalse(new OpsConfig().ApplyUserPin(Path.Combine(dir, "missing")));
            }
            finally
            {
                if (Directory.Exists(dir))
                    Directory.Delete(dir, true);
            }
        }
    }
}
