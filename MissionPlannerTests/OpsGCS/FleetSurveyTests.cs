using System;
using System.Collections.Generic;
using System.Linq;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class FleetSurveyTests
    {
        private static readonly Func<double, double, double?> Flat = (a, b) => 100;

        private static List<double[]> Box(double lat, double lon, double w, double h)
        {
            double dLat = h / 110990.0, dLon = w / (111412.84 * Math.Cos(lat * Math.PI / 180));
            return new List<double[]> { new[] { lat, lon }, new[] { lat, lon + dLon }, new[] { lat + dLat, lon + dLon }, new[] { lat + dLat, lon } };
        }

        private static SurveyCamera Cam(double f) { return new SurveyCamera { Name = "c" + f, FocalMm = f, SensorW = 23.5, SensorH = 15.6, ImageW = 6000, ImageH = 4000 }; }

        private static FleetSurveyVehicle V(string key, string frame, double cruise, double endu, double focal = 16)
        {
            return new FleetSurveyVehicle { Key = key, Name = key, Airframe = frame, Cruise = cruise, EnduranceMin = endu, ReservePct = 20, Camera = Cam(focal), HomeLat = 38.0, HomeLon = 22.49, HomeAmsl = 100 };
        }

        private static SurveyOptions O() { return new SurveyOptions { Frame = 10, Angle = 0, Overlap = 70, Sidelap = 60 }; }

        private static FleetSurveyResult Run(List<double[]> area, double gap, params FleetSurveyVehicle[] v)
        {
            return FleetSurvey.Build(area, O(), 3, gap, v, 60, 150, 30, Flat);
        }

        [TestMethod]
        public void FasterVehicleGetsMoreAndTheyFinishTogether()
        {
            var r = Run(Box(38.01, 22.5, 3000, 2000), 60, V("1:1", "fw", 22, 120), V("2:1", "copter", 10, 120));
            Assert.IsNull(r.Error);
            FleetSurveyVehicle a = r.Vehicles[0], b = r.Vehicles[1];
            Assert.IsTrue(a.Used && b.Used);
            Assert.IsTrue(a.AreaM2 > 1.7 * b.AreaM2, "22 m/s against 10: " + a.AreaM2 / b.AreaM2);
            Assert.AreEqual(6e6, a.AreaM2 + b.AreaM2, 2e4);
            Assert.AreEqual(0, r.LeftM2);
            Assert.AreEqual(a.DurSec, b.DurSec, 0.12 * a.DurSec);
        }

        [TestMethod]
        public void SameResolutionMeansEachCameraItsOwnAltitudeAndLaneGap()
        {
            var r = Run(Box(38.01, 22.5, 3000, 2000), 60, V("1:1", "copter", 12, 90, 16), V("2:1", "copter", 12, 90, 35));
            FleetSurveyVehicle a = r.Vehicles[0], b = r.Vehicles[1];
            Assert.AreEqual(123.1, a.AltM, 0.1);
            Assert.AreEqual(269.2, b.AltM, 0.1);
            Assert.AreEqual(a.FootW, b.FootW, 0.1);      // same pixels on the same ground
            foreach (var v in r.Vehicles)
                Assert.IsTrue(v.Items.Where(i => (bool?)i["sv"] == true && (int)i["cmd"] == 16).All(i => Math.Abs((double)i["alt"] - v.AltM) < .01 && (int)i["frame"] == 10));
        }

        [TestMethod]
        public void NobodyIsPlannedPastTheReserveAndTheRestIsReported()
        {
            var r = Run(Box(38.01, 22.5, 6000, 4000), 60, V("1:1", "copter", 10, 30), V("2:1", "copter", 10, 40));
            Assert.IsNull(r.Error);
            foreach (var v in r.Vehicles.Where(x => x.Used))
                Assert.IsTrue(v.DurSec <= v.UsableSec, v.Key + " " + v.DurSec + " > " + v.UsableSec);
            Assert.IsTrue(r.LeftM2 > 5e6);
            Assert.AreEqual(24e6, r.LeftM2 + r.Vehicles.Where(x => x.Used).Sum(x => x.AreaM2), 1e5);
        }

        [TestMethod]
        public void NoMixOfAreaAndFleetBreaksTheReserveOrLosesGround()
        {
            var rnd = new Random(7);
            var frames = new[] { "copter", "fw", "quad" };
            var flown = 0;
            for (int n = 0; n < 120; n++)
            {
                var area = new List<double[]>();
                for (int k = 0; k < 4; k++)      // a lopsided four-corner area
                {
                    var a = (k + rnd.NextDouble() * .8) * Math.PI / 2;
                    var d = .006 + rnd.NextDouble() * .012;
                    area.Add(new[] { 38.02 + d * Math.Sin(a), 22.52 + d * Math.Cos(a) });
                }

                var fleet = Enumerable.Range(1, 2 + n % 3).Select(i =>
                {
                    var f = frames[rnd.Next(3)];
                    return V(i + ":1", f, f == "copter" ? 8 + rnd.Next(6) : 17 + rnd.Next(8), f == "copter" ? 25 + rnd.Next(30) : 60 + rnd.Next(90), 16 + rnd.Next(12));
                }).ToArray();
                var o = O();
                o.Angle = rnd.Next(180);
                var r = FleetSurvey.Build(area, o, 2.5 + rnd.NextDouble() * 3, 60, fleet, 60, 150, 30, Flat);
                if (r.Error != null)
                    continue;
                flown++;
                foreach (var v in r.Vehicles.Where(x => x.Used))
                    Assert.IsTrue(v.DurSec <= v.UsableSec, n + " " + v.Key + " " + v.DurSec + " > " + v.UsableSec);
                Assert.AreEqual(r.AreaM2, r.LeftM2 + r.Vehicles.Where(x => x.Used).Sum(x => x.AreaM2), r.AreaM2 * .005, "case " + n);
            }

            Assert.IsTrue(flown > 80, "only " + flown);
        }

        [TestMethod]
        public void UnfitVehiclesAreLeftOutWithTheReason()
        {
            var area = Box(38.01, 22.5, 2000, 1500);
            var rover = V("3:1", "rover", 3, 240);
            var blind = V("4:1", "copter", 10, 30);
            blind.Camera = null;
            var unknown = V("5:1", "copter", 10, 0);
            var low = V("6:1", "copter", 10, 60);
            low.CeilingM = 150;
            var wide = V("7:1", "copter", 10, 60, 5);
            var r = Run(area, 60, V("1:1", "copter", 12, 120), rover, blind, unknown, low, wide);
            Assert.IsTrue(r.Vehicles[0].Used);
            StringAssert.Contains(r.Vehicles[1].Why, "aircraft");
            StringAssert.Contains(r.Vehicles[2].Why, "camera");
            StringAssert.Contains(r.Vehicles[3].Why, "endurance");
            StringAssert.Contains(r.Vehicles[4].Why, "ceiling");
            StringAssert.Contains(r.Vehicles[5].Why, "clearance");
            Assert.IsNotNull(Run(area, 60, rover).Error);
            // too far to come back from
            Assert.IsNotNull(Run(Box(38.5, 22.5, 2000, 1500), 60, V("1:1", "copter", 10, 30)).Error);
        }

        [TestMethod]
        public void NeighbouringStripsAndTransitsKeepTheirDistance()
        {
            // three of the same: same height over the ground, so only the sideways distance and the transit bands help
            var r = Run(Box(38.01, 22.5, 4500, 2000), 60, V("1:1", "copter", 12, 120), V("2:1", "copter", 12, 120), V("3:1", "copter", 12, 120));
            Assert.AreEqual(3, r.Vehicles.Count(v => v.Used));
            Assert.AreEqual(0, r.Conflicts.Count, string.Join(" ", r.Conflicts.Select(c => c.A + c.B + " T" + c.T + " " + c.HorizM + "/" + c.VertM)));
            var t = r.Vehicles.Select(v => v.TransitM).ToList();
            for (int i = 0; i < 3; i++)
                for (int j = 0; j < 3; j++)
                    if (i != j)
                        Assert.IsTrue(Math.Abs(t[i] - t[j]) >= 30 && Math.Abs(t[i] - r.Vehicles[j].AltM) >= 30);
        }

        [TestMethod]
        public void LanesAtTheSeamAreNoFurtherApartThanInside()
        {
            var r = Run(Box(38.01, 22.5, 3000, 1500), 60, V("1:1", "fw", 20, 120), V("2:1", "copter", 10, 120));
            var lons = r.Vehicles.SelectMany(v => v.Track.Where(p => p.Tag == "SM").Select(p => p.Lon)).Select(x => x * 111412.84 * Math.Cos(38.01 * Math.PI / 180)).OrderBy(x => x).ToList();
            var gap = lons.Zip(lons.Skip(1), (a, b) => b - a).Max();
            Assert.IsTrue(gap <= r.Vehicles[0].LaneM * 1.01, gap + " against " + r.Vehicles[0].LaneM);
        }

        [TestMethod]
        public void LaneOrderSpansTheTurnAndMissesNothing()
        {
            CollectionAssert.AreEqual(new[] { 0, 1, 2, 3 }, FleetSurvey.LaneOrder(4, 1));
            foreach (var n in new[] { 1, 2, 5, 12, 40, 151 })
                foreach (var k in new[] { 1, 2, 3, 5 })
                {
                    var o = FleetSurvey.LaneOrder(n, k);
                    Assert.AreEqual(n, o.Distinct().Count());
                    if (n >= 12)
                        Assert.IsTrue(o.Zip(o.Skip(1), (a, b) => Math.Abs(a - b) < k).Count(x => x) <= 2 * k, n + "/" + k);
                }
        }

        [TestMethod]
        public void EachMissionTakesOffAndLandsTheAirframesWay()
        {
            var r = Run(Box(38.01, 22.5, 4500, 2000), 60, V("1:1", "fw", 22, 120), V("2:1", "quad", 20, 90), V("3:1", "copter", 12, 60));
            Assert.AreEqual(3, r.Vehicles.Count(v => v.Used));
            Func<int, List<int>> c = i => r.Vehicles[i].Items.Select(x => (int)x["cmd"]).ToList();
            Assert.AreEqual(22, c(0)[0]);
            Assert.AreEqual(84, c(1)[0]);
            Assert.AreEqual(22, c(2)[0]);
            Assert.AreEqual(21, c(0).Last());
            Assert.IsTrue(c(0).Contains(189));
            Assert.AreEqual(85, c(1).Last());
            Assert.AreEqual(20, c(2).Last());
        }

        [TestMethod]
        public void SeparationCatchesACrossingAndTimeOrHeightClearsIt()
        {
            Func<string, double, double, double, double, FleetRoute> route = (k, la, lo, alt, start) => new FleetRoute
            {
                Key = k, Name = k, Airframe = "copter", Cruise = 10, StartSec = start, HomeLat = la, HomeLon = lo, HomeAmsl = 100,
                Items = JArray.Parse("[{cmd:22,frame:3,lat:0,lon:0,alt:30},{cmd:16,frame:3,lat:" + (38.02 - (la - 38.0)).ToString(System.Globalization.CultureInfo.InvariantCulture) + ",lon:" + lo.ToString(System.Globalization.CultureInfo.InvariantCulture) +
                                     ",alt:" + alt.ToString(System.Globalization.CultureInfo.InvariantCulture) + "},{cmd:16,frame:3,lat:38.01,lon:22.6,alt:100},{cmd:20,frame:3,lat:0,lon:0,alt:0}]")
            };
            // head on along the same line
            var c = FleetSeparation.Check(new[] { route("a", 38.0, 22.5, 100, 0), route("b", 38.02, 22.5, 100, 0) }, 150, 30, Flat);
            Assert.AreEqual(1, c.Count);
            Assert.IsTrue(c[0].HorizM < 30);
            Assert.AreEqual(1, FleetSeparation.Check(new[] { route("a", 38.0, 22.5, 100, 0), route("a2", 38.0, 22.5, 100, 5) }, 150, 30, Flat).Count);
            // the same route far behind is clear
            Assert.AreEqual(0, FleetSeparation.Check(new[] { route("a", 38.0, 22.5, 100, 0), route("a2", 38.0, 22.5, 100, 3000) }, 150, 30, Flat).Count);
        }

        [TestMethod]
        public void LandingIsSizedFromTheVehiclesOwnParameters()
        {
            // 17 Dec: the survey ignored WP_LOITER_RAD, and PLAN then refused the approach it had made as too short
            var j = JObject.Parse("{key:'1:1', name:'HAWK-1', airframe:'fw', cruise:22, enduranceMin:180, camera:{name:'x',flen:16,senw:23.5,senh:15.6,imgw:6000,imgh:4000}, home:{lat:38.0, lon:22.49}, landing:{WP_LOITER_RAD:300, AIRSPEED_CRUISE:22, vtol:false, touchdown:null}}");
            var r = Run(Box(38.01, 22.5, 2000, 1500), 60, FleetSurvey.VehicleFromJson(j, Flat));
            Assert.IsNull(r.Error);
            var items = r.Vehicles[0].Items;
            var land = items.Last(i => (int)i["cmd"] == 21);
            var final = items.Last(i => (int)i["cmd"] == 16);
            Assert.AreEqual(1200, FlightActions.DistanceM((double)final["lat"], (double)final["lon"], (double)land["lat"], (double)land["lon"]), 2);
            Assert.AreEqual("p", (string)land["lb"]);
            Assert.IsNull(items.First()["lb"]);
        }

        [TestMethod]
        public void LongerStartIntervalClearsVehiclesThatFollowEachOther()
        {
            Func<string, FleetRoute> route = k => new FleetRoute
            {
                Key = k, Name = k, Airframe = "copter", Cruise = 10, HomeLat = 38.0, HomeLon = 22.5, HomeAmsl = 100,
                Items = JArray.Parse("[{cmd:22,frame:3,lat:0,lon:0,alt:30},{cmd:16,frame:3,lat:38.03,lon:22.5,alt:100},{cmd:16,frame:3,lat:38.03,lon:22.6,alt:100},{cmd:20,frame:3,lat:0,lon:0,alt:0}]")
            };
            var rs = new[] { route("a"), route("b") };
            rs[1].StartSec = 10;
            var ts = rs.Select(x => FleetSeparation.Fly(x, Flat)).ToList();
            Assert.IsTrue(FleetSeparation.Check(rs, ts, 150, 30).Count > 0);
            var g = FleetSeparation.GapThatClears(rs, ts, 150, 30, 10);
            Assert.IsTrue(g.HasValue && g > 10);
            Assert.AreEqual(10, rs[1].StartSec);                // only tried, not changed
            rs[1].StartSec = g.Value;
            Assert.AreEqual(0, FleetSeparation.Check(rs, ts, 150, 30).Count);
        }

        [TestMethod]
        public void GimbalCameraFliesLowerForTheSameResolution()
        {
            var down = V("1:1", "copter", 10, 60);
            var ahead = V("2:1", "copter", 10, 60);
            ahead.Camera.Gimbal = true;
            ahead.Camera.TiltDeg = 30;
            var r = FleetSurvey.Build(Box(38.01, 22.5, 1500, 1200), O(), 5, 60, new[] { down, ahead }, 60, 150, 30, Flat);
            Assert.IsNull(r.Error);
            Assert.AreEqual(down.AltM / 2, ahead.AltM, 0.2);    // sin 30°
            var v = r.Vehicles.Single(x => x.Key == "2:1");
            if (v.Used)
                Assert.AreEqual(-30.0, (double)v.Items.Single(i => (int)i["cmd"] == 205)["p1"]);
        }

        [TestMethod]
        public void TimeInTheAirCountsHoldsSurveyPaceAndSpeedChanges()
        {
            var r = new FleetRoute { Airframe = "copter", Cruise = 10, HomeLat = 38, HomeLon = 22.5, HomeAmsl = 0 };
            r.Items = JArray.Parse("[{cmd:22,alt:30,frame:3},{cmd:16,frame:3,lat:38.009,lon:22.5,alt:30,p1:20},{cmd:178,p1:1,p2:5},{cmd:16,frame:3,lat:38.018,lon:22.5,alt:30,sv:true}]");
            Assert.AreEqual(12 + 99.9 + 20 + 249.7, FleetSeparation.Fly(r, null).Dur, 1.5);
        }

        [TestMethod]
        public void PageRoundTrip()
        {
            var j = JObject.Parse("{key:'1:1', name:'HAWK-1', airframe:'fw', cruise:22, enduranceMin:120, ceilingM:3000, camera:{name:'x',flen:16,senw:23.5,senh:15.6,imgw:6000,imgh:4000}, home:{lat:38.0, lon:22.49}}");
            var v = FleetSurvey.VehicleFromJson(j, Flat);
            Assert.AreEqual(100.0, v.HomeAmsl);
            Assert.AreEqual(20.0, v.ReservePct);
            var o = FleetSurvey.ToJson(Run(Box(38.01, 22.5, 2000, 1500), 60, v, V("2:1", "rover", 3, 100)));
            Assert.IsTrue((bool)o["ok"]);
            Assert.AreEqual(1, ((JArray)o["arrivals"]).Count);
            Assert.IsFalse((bool)o["vehicles"][1]["used"]);
        }
    }
}
