using System;
using System.Collections.Generic;
using System.Linq;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class FleetPatrolTests
    {
        private static readonly Func<double, double, double?> Flat = (a, b) => 100;

        private static List<double[]> Box(double lat, double lon, double w, double h)
        {
            double dLat = h / 110990.0, dLon = w / (111412.84 * Math.Cos(lat * Math.PI / 180));
            return new List<double[]> { new[] { lat, lon }, new[] { lat, lon + dLon }, new[] { lat + dLat, lon + dLon }, new[] { lat + dLat, lon } };
        }

        /// <summary>A small EO camera: 1920 px across a 6.4 × 4.8 mm sensor behind a 25 mm lens.</summary>
        private static SurveyCamera Cam() { return new SurveyCamera { Name = "eo", FocalMm = 25, SensorW = 6.4, SensorH = 4.8, ImageW = 1920, ImageH = 1440 }; }

        private static FleetSurveyVehicle V(string key, string frame, double cruise, double endu, double lat = 38.0, double lon = 22.49)
        {
            return new FleetSurveyVehicle { Key = key, Name = key, Airframe = frame, Cruise = cruise, EnduranceMin = endu, ReservePct = 20, Camera = Cam(), HomeLat = lat, HomeLon = lon, HomeAmsl = 100 };
        }

        private static PatrolResult Run(List<double[]> area, List<PriorityArea> prio, PatrolOptions po, params FleetSurveyVehicle[] v)
        {
            return FleetPatrol.Build(area, prio, new SurveyOptions { Frame = 10, Angle = 0 }, po, 60, v, 60, 150, 30, Flat);
        }

        [TestMethod]
        public void JohnsonFactorsMatchTheTransferFunction()
        {
            Assert.AreEqual(1.0, Johnson.Factor(0.5), 0.005);
            Assert.AreEqual(1.45, Johnson.Factor(0.8), 0.01);
            Assert.AreEqual(1.75, Johnson.Factor(0.9), 0.01);
            Assert.AreEqual(2.04, Johnson.Factor(0.95), 0.01);
            Assert.AreEqual(0.5, Johnson.Probability(1), 1e-9);
        }

        [TestMethod]
        public void ResolutionForAThreeByFiveMetreTarget()
        {
            // critical dimension √15 = 3.87 m
            Assert.AreEqual(1.94, Johnson.MaxGsdM(5, 3, JohnsonTask.Detection, 0.5), 0.01);
            Assert.AreEqual(1.10, Johnson.MaxGsdM(5, 3, JohnsonTask.Detection, 0.9), 0.01);
            Assert.AreEqual(0.33, Johnson.MaxGsdM(5, 3, JohnsonTask.Recognition, 0.8), 0.01);
            Assert.AreEqual(0.30, Johnson.MaxGsdM(5, 3, JohnsonTask.Identification, 0.5), 0.01);
            Assert.AreEqual(12.8, Johnson.PixelsNeeded(JohnsonTask.Identification, 0.5), 0.05);
        }

        [TestMethod]
        public void LoopEndsBesideItsFirstLane()
        {
            CollectionAssert.AreEqual(new List<int> { 0, 2, 3, 1 }, FleetPatrol.LoopOrder(4));
            CollectionAssert.AreEqual(new List<int> { 0, 2, 4, 5, 3, 1 }, FleetPatrol.LoopOrder(6));
            CollectionAssert.AreEqual(new List<int> { 0 }, FleetPatrol.LoopOrder(1));
            var o = FleetPatrol.LoopOrder(10);
            Assert.AreEqual(10, o.Distinct().Count());
            Assert.AreEqual(1, Math.Abs(o[o.Count - 1] - o[0]));
        }

        [TestMethod]
        public void GridIsOneOfThreeSizes()
        {
            Assert.AreEqual(100, PatrolOptions.FromJson(new JObject { ["gridM"] = 120 }).GridM);
            Assert.AreEqual(300, PatrolOptions.FromJson(new JObject { ["gridM"] = 300 }).GridM);
            Assert.AreEqual(500, PatrolOptions.FromJson(new JObject { ["gridM"] = 900 }).GridM);
        }

        [TestMethod]
        public void EveryCellLoopsForEverThenHasALandingStart()
        {
            var r = Run(Box(38.01, 22.5, 3000, 2000), null, new PatrolOptions { DefaultLevel = 3 }, V("1:1", "copter", 12, 60), V("2:1", "copter", 12, 60));
            Assert.IsNull(r.R.Error, r.R.Error);
            foreach (var c in r.Cells.Where(c => c.V.Used))
            {
                var items = c.V.Items;
                int jump = -1;
                for (int i = 0; i < items.Count; i++)
                    if ((int)items[i]["cmd"] == 177)
                        jump = i;
                Assert.IsTrue(jump > 0, "DO_JUMP");
                Assert.AreEqual(-1, (double)items[jump]["p2"], "repeat for ever");
                var target = (int)(double)items[jump]["p1"] - 1;
                Assert.AreEqual(16, (int)items[target]["cmd"]);
                Assert.IsTrue((bool?)items[target]["sv"] == true, "jumps to the first lane");
                Assert.IsTrue(items.Skip(jump + 1).Any(x => (int)x["cmd"] == 189), "DO_LAND_START after the loop");
            }
        }

        [TestMethod]
        public void CellsCoverTheAreaAndPriorityCellsAreSmaller()
        {
            var area = Box(38.01, 22.5, 4000, 2000);
            var p1 = new PriorityArea { Level = 1, Points = Box(38.01, 22.5, 1000, 2000) };
            var po = new PatrolOptions { DefaultLevel = 3 };
            po.Task = new[] { JohnsonTask.Detection, JohnsonTask.Detection, JohnsonTask.Detection };   // same altitude everywhere: only the revisit time differs
            // continuous cover takes two aircraft per cell (one in the air, one swapping its battery): four make two cells
            var r = Run(area, new List<PriorityArea> { p1 }, po, V("1:1", "copter", 12, 90), V("2:1", "copter", 12, 90), V("3:1", "copter", 12, 90), V("4:1", "copter", 12, 90));
            Assert.IsNull(r.R.Error, r.R.Error);
            var used = r.Cells.Where(c => c.V.Used).ToList();
            Assert.AreEqual(2, used.Count);
            Assert.AreEqual(8e6, used.Sum(c => c.V.AreaM2), 2e5, "the cells cover the area");
            var hot = used.First(c => c.Levels.Contains(1));
            var cold = used.First(c => !ReferenceEquals(c, hot));
            Assert.IsTrue(hot.V.AreaM2 < cold.V.AreaM2, "the P1 cell must loop faster: " + hot.V.AreaM2 + " / " + cold.V.AreaM2);
        }

        [TestMethod]
        public void ShortEnduranceAsksForMoreAirframes()
        {
            var r = Run(Box(38.01, 22.5, 2000, 2000), null, new PatrolOptions { SwapMin = 15 }, V("1:1", "copter", 12, 25));
            Assert.IsNull(r.R.Error, r.R.Error);
            var c = r.Cells.First(x => x.V.Used);
            Assert.IsTrue(c.Airframes >= 2, "20 min on station and a 15 min swap: " + c.Airframes);
            Assert.IsTrue(r.Shortfall, "one aircraft cannot keep the cell covered");
        }

        [TestMethod]
        public void SpareAircraftBecomeReliefs()
        {
            var r = Run(Box(38.01, 22.5, 2000, 2000), null, new PatrolOptions { SwapMin = 15 },
                V("1:1", "copter", 12, 40), V("2:1", "copter", 12, 40), V("3:1", "copter", 12, 40));
            Assert.IsNull(r.R.Error, r.R.Error);
            var reliefs = r.Cells.SelectMany(c => c.Reliefs).Count();
            Assert.IsTrue(reliefs >= 1, "a spare aircraft relieves a cell");
            Assert.AreEqual(3, r.Cells.Count(c => c.V.Used) + reliefs + r.R.Vehicles.Count(v => !v.Used && v.Why != null && v.Why.StartsWith("spare")));
        }

        [TestMethod]
        public void PageAnswerCarriesThePatrolFigures()
        {
            var po = new PatrolOptions();
            var r = Run(Box(38.01, 22.5, 2000, 2000), null, po, V("1:1", "copter", 12, 60), V("2:1", "copter", 12, 60));
            var j = FleetPatrol.ToJson(r, po);
            Assert.IsTrue((bool)j["ok"]);
            Assert.AreEqual(3, ((JArray)j["patrol"]["revisitSec"]).Count);
            Assert.IsTrue(((JArray)j["patrol"]["cells"]).Count >= 1);
        }
    }
}
