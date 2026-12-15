using System;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class SimPlanTests
    {
        private static SimRequest Req(string model = "plane", int count = 1)
        {
            return new SimRequest { Model = model, Version = "stable", Lat = 38.1, Lon = 23.7, AltAmsl = 120, Heading = 90, Count = count, Speedup = 1 };
        }

        [TestMethod]
        public void ValidatesRequests()
        {
            Assert.IsNull(SimPlan.Validate(Req()));
            Assert.IsNotNull(SimPlan.Validate(Req("submarine")));
            var r = Req(); r.Lat = 0; r.Lon = 0;
            Assert.IsNotNull(SimPlan.Validate(r));
            Assert.IsNotNull(SimPlan.Validate(Req(count: 11)));
            r = Req(); r.Version = "nightly";
            Assert.IsNotNull(SimPlan.Validate(r));
            r = Req(); r.Speedup = 0;
            Assert.IsNotNull(SimPlan.Validate(r));
        }

        [TestMethod]
        public void OneInstancePerVehicleWithOwnPortSysidAndFolder()
        {
            var list = SimPlan.Build(Req("copter", 3), @"C:\sitl\copter.parm");
            Assert.AreEqual(3, list.Count);
            Assert.AreEqual(5760, list[0].TcpPort);
            Assert.AreEqual(5780, list[2].TcpPort);
            Assert.AreEqual(3, list[2].SysId);
            Assert.AreEqual("copter3", list[2].DirName);
            Assert.IsTrue(list[1].Args.StartsWith("-M+ -s1 --home "));
            Assert.IsTrue(list[1].Args.Contains("--instance 1 --serial0 tcp:0"));
            Assert.IsTrue(list[1].Args.Contains("--defaults \"C:\\sitl\\copter.parm,identity.parm\""));
            Assert.IsTrue(list[2].IdentityParm.Contains("SYSID_THISMAV=3"));
            Assert.IsTrue(list[2].IdentityParm.Contains("BATT_CAPACITY=10000"));
            Assert.IsTrue(list[2].IdentityParm.Contains("SIM_BATT_CAP_AH=10.0"));
        }

        [TestMethod]
        public void VehiclesLineUpAbreastTwentyMetresApart()
        {
            var list = SimPlan.Build(Req("plane", 2), null);
            // heading 090: abreast means to the south (bearing 180), about 20 m
            Assert.AreEqual(38.1, list[0].Lat, 1e-9);
            Assert.IsTrue(list[1].Lat < list[0].Lat);
            Assert.AreEqual(23.7, list[1].Lon, 1e-6);
            var dLatM = (list[0].Lat - list[1].Lat) * 111195;
            Assert.AreEqual(20, dLatM, 0.2);
            Assert.IsTrue(list[0].Args.Contains("--defaults \"identity.parm\""));
        }

        [TestMethod]
        public void DownloadFoldersFollowVersionAndVehicle()
        {
            Assert.AreEqual(SimPlan.BaseUrl + "PlaneStable/", SimPlan.DownloadBase(SimPlan.Model("quadplane"), "stable"));
            Assert.AreEqual(SimPlan.BaseUrl + "CopterStable/", SimPlan.DownloadBase(SimPlan.Model("heli"), "stable"));
            Assert.AreEqual(SimPlan.BaseUrl + "Beta/", SimPlan.DownloadBase(SimPlan.Model("rover"), "beta"));
            Assert.AreEqual(SimPlan.BaseUrl, SimPlan.DownloadBase(SimPlan.Model("plane"), "dev"));
            Assert.IsNull(SimPlan.DownloadBase(SimPlan.Model("plane"), "local"));
            var r = Req(); r.Wipe = true;
            Assert.IsTrue(SimPlan.Build(r, null)[0].Args.EndsWith(" --wipe"));
        }
    }
}
