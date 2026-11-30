using System;
using System.IO;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class UnitZoneTests
    {
        private static Zone Unit(string ident, double airR)
        {
            return ZoneStore.FromJson(JObject.Parse("{id:'u1', kind:'unit', shape:'circle', name:'2 Coy', lat:38, lon:23, radius:2000, ident:'" + ident +
                                                    "', utype:'inf', ech:'15', airR:" + airR + ", effCeil:700, siteH:2, los:true}"));
        }

        [TestMethod]
        public void UnitIsSharedAndReadsWez()
        {
            var u = Unit("hostile", 1000);
            Assert.IsTrue(ZoneKind.IsShared(ZoneKind.Unit));
            Assert.AreEqual(2000, u.Radius, 1e-9);
            Assert.AreEqual(1000, u.AirRange, 1e-9);
            Assert.AreEqual("hostile", u.Identity);
        }

        [TestMethod]
        public void HostileOrSuspectUnitWithAirWezIsAThreat()
        {
            foreach (var id in new[] { "hostile", "suspect" })
            {
                var t = ZoneKind.AsAirThreat(Unit(id, 1000));
                Assert.IsNotNull(t);
                Assert.AreEqual(ZoneKind.Threat, t.Kind);
                Assert.AreEqual(1000, t.Radius, 1e-9); // the air WEZ, not the ground WEZ
                Assert.AreEqual(700, t.EffCeiling, 1e-9);
                Assert.AreEqual("u1", t.Id);
            }
        }

        [TestMethod]
        public void FriendNeutralUnknownOrNoAirWezIsNotAThreat()
        {
            Assert.IsNull(ZoneKind.AsAirThreat(Unit("friend", 1000)));
            Assert.IsNull(ZoneKind.AsAirThreat(Unit("neutral", 1000)));
            Assert.IsNull(ZoneKind.AsAirThreat(Unit("unknown", 1000)));
            Assert.IsNull(ZoneKind.AsAirThreat(Unit("hostile", 0)));
        }

        [TestMethod]
        public void ThreatZoneIsItselfNoFlyIsNot()
        {
            var thr = ZoneStore.FromJson(JObject.Parse("{id:'t', kind:'threat', shape:'circle', lat:38, lon:23, radius:5000}"));
            Assert.AreSame(thr, ZoneKind.AsAirThreat(thr));
            var nfz = ZoneStore.FromJson(JObject.Parse("{id:'n', kind:'nfz', shape:'circle', lat:38, lon:23, radius:5000}"));
            Assert.IsNull(ZoneKind.AsAirThreat(nfz));
        }

        [TestMethod]
        public void StoreKeepsUnits()
        {
            var dir = Path.Combine(Path.GetTempPath(), "opsgcs-units-" + Guid.NewGuid().ToString("N"));
            try
            {
                var file = Path.Combine(dir, "zones.json");
                new ZoneStore(file).Save(JArray.Parse("[{id:'u', kind:'unit', shape:'circle', name:'Tank Pl', lat:38, lon:23, radius:3000, ident:'hostile', utype:'armour', ech:'14', airR:1500}]"));
                var again = new ZoneStore(file);
                again.Load();
                Assert.AreEqual(1, again.Zones().Count);
                Assert.AreEqual("armour", (string)again.Json()[0]["utype"]); // page fields survive the round trip
                Assert.AreEqual(1500, again.Zones()[0].AirRange, 1e-9);
            }
            finally
            {
                if (Directory.Exists(dir))
                    Directory.Delete(dir, true);
            }
        }
    }
}
