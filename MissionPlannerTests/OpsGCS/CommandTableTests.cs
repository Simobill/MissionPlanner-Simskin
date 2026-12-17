using System;
using System.Collections.Generic;
using System.IO;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class CommandTableTests
    {
        private static CommandTable T()
        {
            return new CommandTable(null);
        }

        [TestMethod]
        public void ShippedTableIsValid()
        {
            Assert.IsNull(CommandTable.Validate((JObject)CommandTable.Default()["verbs"]));
        }

        [TestMethod]
        public void StartPerClassAndState()
        {
            var r = T().Resolve("start", VehicleClass.Copter, TaskStateKind.Ready, false, false);
            Assert.IsTrue(r.Ok);
            Assert.AreEqual("mode AUTO, then MISSION_START", r.Sends);
            Assert.AreEqual("mode AUTO", T().Resolve("start", VehicleClass.Plane, TaskStateKind.Ready, false, false).Sends);
            var no = T().Resolve("start", VehicleClass.Copter, TaskStateKind.Paused, false, true);
            Assert.IsFalse(no.Ok);
            StringAssert.StartsWith(no.Why, "not from PAUSED");
        }

        [TestMethod]
        public void ContinueBranchesOnPause()
        {
            var a = T().Resolve("continue", VehicleClass.Plane, TaskStateKind.Paused, true, true);
            StringAssert.StartsWith(a.Sends, "undo the pause");
            var b = T().Resolve("continue", VehicleClass.Plane, TaskStateKind.Holding, false, true);
            Assert.AreEqual("mode AUTO", b.Sends);
            CollectionAssert.Contains(b.Expect, TaskStateKind.Executing);
        }

        [TestMethod]
        public void LoiterHoldsFromAnyFlyingState()
        {
            foreach (var k in new[] { TaskStateKind.Executing, TaskStateKind.Returning, TaskStateKind.Orbiting, TaskStateKind.GoingTo, TaskStateKind.Manual })
                Assert.IsTrue(T().Resolve("loiter", VehicleClass.Plane, k, false, true).Ok, k.ToString());
            Assert.IsFalse(T().Resolve("loiter", VehicleClass.Plane, TaskStateKind.Landing, false, true).Ok);
            Assert.IsFalse(T().Resolve("loiter", VehicleClass.Copter, TaskStateKind.Safe, false, false).Ok);
            var r = T().Resolve("loiter", VehicleClass.Copter, TaskStateKind.Returning, false, true);
            StringAssert.Contains(r.Sends, "hold mode");
            Assert.AreEqual(CommandTable.HoldModeToken, (string)r.Steps[0]["mode"]);
            CollectionAssert.AreEqual(new[] { TaskStateKind.Holding }, r.Expect);
            Assert.AreEqual("ORBIT AT", T().Resolve("orbit", VehicleClass.Plane, TaskStateKind.Executing, false, true).Label);
            Assert.AreEqual("HOLD", T().Resolve("hold", VehicleClass.Plane, TaskStateKind.Executing, false, true).Label);
            Assert.AreEqual("LAND", T().Resolve("land", VehicleClass.Plane, TaskStateKind.Executing, false, true).Label);
        }

        [TestMethod]
        public void NotOfferedForClass()
        {
            var r = T().Resolve("land", VehicleClass.Rover, TaskStateKind.Executing, false, true);
            Assert.IsFalse(r.Ok);
            Assert.AreEqual("not offered for rovers", r.Why);
            StringAssert.StartsWith(T().Resolve("land", VehicleClass.Plane, TaskStateKind.Executing, false, true).Sends, "GCS LAND");
        }

        [TestMethod]
        public void ParamsAndValidation()
        {
            var args = new Dictionary<string, double> { { "wp", 4 } };
            Assert.AreEqual(4f, CommandTable.Param("$wp", args));
            Assert.AreEqual(2.5f, CommandTable.Param(2.5, args));
            Assert.ThrowsException<ArgumentException>(() => CommandTable.Param("$lat", args));
            var bad = JObject.Parse("{ x: { by: { Copter: { steps: [ { cmd: 'NOT_A_COMMAND' } ] } } } }");
            StringAssert.Contains(CommandTable.Validate(bad), "unknown MAV_CMD");
            var bad2 = JObject.Parse("{ x: { by: { Copter: { steps: [ { fly: 'away' } ] } } } }");
            StringAssert.Contains(CommandTable.Validate(bad2), "unknown step");
        }

        [TestMethod]
        public void FileRoundTripAndBrokenEdit()
        {
            var dir = Path.Combine(Path.GetTempPath(), "opsgcs-cmd-" + Guid.NewGuid().ToString("N"));
            var f = Path.Combine(dir, CommandTable.FileName);
            try
            {
                var t = new CommandTable(f);
                t.Load();
                Assert.IsTrue(File.Exists(f));
                var o = JObject.Parse(File.ReadAllText(f));
                o["verbs"]["return"]["by"]["Other"]["steps"][0]["mode"] = "SMART_RTL";
                File.WriteAllText(f, o.ToString());
                t.Load();
                Assert.IsNull(t.LoadError);
                Assert.AreEqual("mode SMART_RTL", t.Resolve("return", VehicleClass.Copter, TaskStateKind.Executing, false, true).Sends);
                File.WriteAllText(f, "{ verbs: { return: { by: { Other: { steps: [ { cmd: 'BOGUS' } ] } } } } }");
                t.Load();
                Assert.IsNotNull(t.LoadError);
                Assert.AreEqual("mode SMART_RTL", t.Resolve("return", VehicleClass.Copter, TaskStateKind.Executing, false, true).Sends);
            }
            finally
            {
                Directory.Delete(dir, true);
            }
        }

        [TestMethod]
        public void OlderFileIsUpgradedAndKept()
        {
            var dir = Path.Combine(Path.GetTempPath(), "opsgcs-cmd-" + Guid.NewGuid().ToString("N"));
            var f = Path.Combine(dir, CommandTable.FileName);
            try
            {
                Directory.CreateDirectory(dir);
                var old = CommandTable.Default();
                old.Remove("version");
                old["verbs"]["land"]["by"]["Plane"]["steps"][0] = JObject.Parse("{ mode: 'QLAND' }");
                File.WriteAllText(f, old.ToString());
                var t = new CommandTable(f);
                t.Load();
                Assert.IsNull(t.LoadError);
                Assert.IsNotNull(t.Upgraded);
                Assert.IsTrue(File.Exists(f + ".v1.bak"));
                StringAssert.StartsWith(t.Resolve("land", VehicleClass.Plane, TaskStateKind.Executing, false, true).Sends, "GCS LAND");
                t.Load();
                Assert.IsNull(t.Upgraded); // now current: left alone
            }
            finally
            {
                Directory.Delete(dir, true);
            }
        }

        [TestMethod]
        public void LandHowPerType()
        {
            Assert.AreEqual("LAND", FlightActions.LandHow(VehicleClass.Copter, 2));
            Assert.AreEqual("LOITER2QLAND", FlightActions.LandHow(VehicleClass.Plane, 22));
            Assert.AreEqual("Loiter to QLand", FlightActions.FindMode(new[] { "Auto", "Loiter to QLand", "QLand" }, "LOITER2QLAND"));
            Assert.AreEqual("QLAND", FlightActions.FindMode(new[] { "AUTO", "QLAND" }, "LOITER2QLAND", "QLAND"));
            Assert.AreEqual("DO_LAND_START", FlightActions.LandHow(VehicleClass.Plane, 1));
            Assert.IsNull(FlightActions.LandHow(VehicleClass.Rover, 10));
            var v = 0.0;
            var air = new ActionContext { Connected = true, Armed = true, InAir = true, Class = VehicleClass.Plane, MavType = 22 };
            Assert.IsNull(FlightActions.Check(FlightActions.LandAt, ref v, false, air));
            air.MavType = 1;
            StringAssert.Contains(FlightActions.Check(FlightActions.LandAt, ref v, false, air), "mission approach");
            air.Class = VehicleClass.Copter;
            Assert.IsNull(FlightActions.Check(FlightActions.LandAt, ref v, false, air));
        }
    }
}
