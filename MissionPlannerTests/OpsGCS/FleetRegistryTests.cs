using System;
using System.IO;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class FleetRegistryTests
    {
        private static string TempFile()
        {
            return Path.Combine(Path.GetTempPath(), "opsgcs-fleet-" + Guid.NewGuid().ToString("N"), FleetRegistry.FileName);
        }

        [TestMethod]
        public void StarterRolesAreWrittenWhenThereIsNoFile()
        {
            var f = TempFile();
            try
            {
                var r = new FleetRegistry(f);
                r.Load();
                Assert.IsTrue(File.Exists(f));
                Assert.IsTrue(r.Roles.Count >= 5);
                Assert.IsNotNull(r.Role("isr-fw"));
            }
            finally
            {
                Directory.Delete(Path.GetDirectoryName(f), true);
            }
        }

        [TestMethod]
        public void BindingsSurviveAndUnknownFieldsAreKept()
        {
            var f = TempFile();
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(f));
                File.WriteAllText(f, "{ roles: [ { id: 'a', name: 'Alpha', callsign: 'HAWK', sensors: [ { hfovDeg: 42 } ], myField: 7 }, { id: 'a', name: 'dup' }, { name: 'no id' } ], extra: 'keep' }");
                var r = new FleetRegistry(f);
                r.Load();
                Assert.AreEqual(1, r.Roles.Count);
                Assert.IsNull(r.Bind(3, "a", ""));
                Assert.IsNull(r.Bind(5, "a", "VIPER"));
                Assert.IsNotNull(r.Bind(6, "zzz", ""));
                Assert.IsNull(r.Save());

                var again = new FleetRegistry(f);
                again.Load();
                Assert.AreEqual(2, again.Bindings.Count);
                Assert.AreEqual("HAWK-1", again.CallsignOf(3));
                Assert.AreEqual("VIPER", again.CallsignOf(5));
                Assert.IsNull(again.CallsignOf(9));
                Assert.AreEqual(42, again.CameraFovOf(3).Value, 1e-9);
                Assert.AreEqual(7, (int)again.Role("a")["myField"]);
                Assert.AreEqual("keep", (string)JObject.Parse(File.ReadAllText(f))["extra"]);
                Assert.IsTrue(again.Unbind(3));
                Assert.IsNull(again.RoleOf(3));
            }
            finally
            {
                Directory.Delete(Path.GetDirectoryName(f), true);
            }
        }

        [TestMethod]
        public void BrokenFileKeepsLastGoodAndSaysWhy()
        {
            var f = TempFile();
            try
            {
                var r = new FleetRegistry(f);
                r.Load();
                var n = r.Roles.Count;
                File.WriteAllText(f, "{ roles: [ ");
                r.Load();
                Assert.IsNotNull(r.LoadError);
                Assert.AreEqual(n, r.Roles.Count);
            }
            finally
            {
                Directory.Delete(Path.GetDirectoryName(f), true);
            }
        }
    }
}
