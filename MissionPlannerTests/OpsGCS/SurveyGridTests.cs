using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class SurveyGridTests
    {
        private const double MLat = 110990.0, D2R = Math.PI / 180;

        private static double MLon(double lat) { return 111412.84 * Math.Cos(lat * D2R) - 93.5 * Math.Cos(3 * lat * D2R); }

        /// <summary>A w × h metre rectangle (east × north) with its south-west corner at lat, lon.</summary>
        private static List<double[]> Box(double lat, double lon, double w, double h)
        {
            double dLat = h / MLat, dLon = w / MLon(lat);
            return new List<double[]> { new[] { lat, lon }, new[] { lat, lon + dLon }, new[] { lat + dLat, lon + dLon }, new[] { lat + dLat, lon } };
        }

        private static double D(SurveyPoint a, SurveyPoint b)
        {
            double dy = (b.Lat - a.Lat) * MLat, dx = (b.Lon - a.Lon) * MLon(a.Lat);
            return Math.Sqrt(dx * dx + dy * dy);
        }

        private static SurveyCamera Cam() { return new SurveyCamera { Name = "t", FocalMm = 16, SensorW = 23.5, SensorH = 15.6, ImageW = 6000, ImageH = 4000 }; }

        private static SurveyOptions Manual(double lane, double shot, double angle)
        {
            return new SurveyOptions { ManualSpacing = true, LaneM = lane, ShotM = shot, Angle = angle, StartFrom = "bl" };
        }

        private static List<int> Cmds(SurveyResult r) { return r.Items.Select(i => (int)i["cmd"]).ToList(); }

        [TestMethod]
        public void CameraFiguresMatchMissionPlanner()
        {
            double w, h, gsd, lane, shot;
            SurveyGrid.Footprint(Cam(), 100, out w, out h, out gsd);
            Assert.AreEqual(146.875, w, 1e-6);
            Assert.AreEqual(97.5, h, 1e-6);
            Assert.AreEqual(2.4375, gsd, 1e-6);
            SurveyGrid.Spacing(Cam(), 100, true, 50, 60, out lane, out shot);
            Assert.AreEqual(58.75, lane, 1e-6);
            Assert.AreEqual(48.75, shot, 1e-6);
            SurveyGrid.Spacing(Cam(), 100, false, 50, 60, out lane, out shot);
            Assert.AreEqual(39.0, lane, 1e-6);
            Assert.AreEqual(73.4375, shot, 1e-6);
        }

        private static SurveyCamera Gimbal(double tilt)
        {
            // 60° across, 16:9, as the page makes it from the field of view
            var w = 20 * Math.Tan(30 * D2R);
            return new SurveyCamera { Name = "g", Gimbal = true, TiltDeg = tilt, FocalMm = 10, SensorW = w, SensorH = w * 9 / 16, ImageW = 1920, ImageH = 1080 };
        }

        [TestMethod]
        public void GimbalLookingAheadSeesATrapeziumInFront()
        {
            double w, h, gsd;
            SurveyGrid.Footprint(Gimbal(90), 100, out w, out h, out gsd);
            Assert.AreEqual(115.5, w, 0.1);                     // straight down: as any mapping camera
            Assert.AreEqual(0, SurveyGrid.NearM(Gimbal(90), 100));
            SurveyGrid.Footprint(Gimbal(30), 100, out w, out h, out gsd);
            // half the picture is 18° high: from 48° to 12° below the horizon
            Assert.AreEqual(90.1, SurveyGrid.NearM(Gimbal(30), 100), 0.5);
            Assert.AreEqual(100 / Math.Tan(12 * D2R) - 100 / Math.Tan(48 * D2R), h, 4);
            Assert.AreEqual(147.8, w, 1);                       // the near edge, its narrowest
            Assert.AreEqual(2 * 115.5 / 1920 * 100, gsd, 0.05); // twice as far to the centre
        }

        [TestMethod]
        public void GimbalLanesStartEarlierAndPointTheCameraFirst()
        {
            var o = new SurveyOptions { Camera = Gimbal(30), Angle = 0, StartFrom = "bl", Overlap = 50, Sidelap = 30, Alt = 100 };
            var r = SurveyGrid.Build(Box(38.0, 22.5, 400, 1000), o, null, 100);
            Assert.IsNull(r.Error);
            var near = SurveyGrid.NearM(Gimbal(30), 100);
            var s = r.Track.First(p => p.Tag == "S");
            var e = r.Track.First(p => p.Tag == "E");
            Assert.AreEqual(1000, D(s, e), 4);                  // as long as the area
            Assert.AreEqual(-near, (s.Lat - 38.0) * MLat, 3);   // but begun that much before it
            Assert.AreEqual(205, Cmds(r)[0]);
            Assert.AreEqual(-30.0, (double)r.Items[0]["p1"]);
            o.Pattern = "spiral";
            StringAssert.Contains(SurveyGrid.Build(Box(38.0, 22.5, 400, 1000), o, null, 100).Error, "straight down");
            // the page cannot ask for a nose that does not follow the lane
            var j = JObject.Parse("{camForward:false, headingHold:90, camera:{name:'g',gimbal:true,tilt:30,flen:10,senw:11.5,senh:6.5,imgw:1920,imgh:1080}}");
            var p2 = SurveyOptions.FromJson(j);
            Assert.IsTrue(p2.CamForward && p2.HeadingHold == null && p2.Camera.Oblique);
        }

        [TestMethod]
        public void LanesCoverTheAreaAtTheSpacingAsked()
        {
            var r = SurveyGrid.Build(Box(38.0, 22.5, 400, 1000), Manual(100, 50, 0), null, 100);
            Assert.IsNull(r.Error);
            Assert.AreEqual(4, r.Lanes);
            var s = r.Track.Where(p => p.Tag == "S").ToList();
            var e = r.Track.Where(p => p.Tag == "E").ToList();
            for (int i = 0; i < 4; i++)
                Assert.AreEqual(1000, D(s[i], e[i]), 4);
            for (int i = 1; i < 4; i++)
                Assert.AreEqual(100, D(e[i - 1], s[i]), 1);
            // a true bearing, 0° east-west drift, on the zone's edge as well
            Assert.AreEqual(s[0].Lon, e[0].Lon, 1e-6);
        }

        [TestMethod]
        public void LaneBearingIsTrueAwayFromTheZoneCentre()
        {
            var r = SurveyGrid.Build(Box(38.1, 23.95, 400, 1000), Manual(100, 0, 0), null, 100);
            // Trigger needs a photo distance
            Assert.IsNotNull(r.Error);
            var o = Manual(100, 50, 0);
            r = SurveyGrid.Build(Box(38.1, 23.95, 400, 1000), o, null, 100);
            foreach (var s in r.Track.Where(p => p.Tag == "S").Zip(r.Track.Where(p => p.Tag == "E"), Tuple.Create))
                Assert.AreEqual(s.Item1.Lon, s.Item2.Lon, 1e-6);
        }

        [TestMethod]
        public void HomeAcrossTheUtmZoneEdgeStillPicksTheNearestCorner()
        {
            // 24°E splits east Attica: area just east of it, home to the west, nearest the south-west corner
            var area = Box(38.0, 24.001, 600, 600);
            var o = Manual(100, 50, 0);
            o.StartFrom = "home";
            var r = SurveyGrid.Build(area, o, new[] { 37.98, 23.97 }, 100);
            Assert.IsTrue(r.Track[0].Lon < 24.001 + 0.0015, "starts on the west side");
            Assert.AreEqual(38.0, r.Track[0].Lat, 0.0005);
            // and an area across the edge keeps its lanes whole
            r = SurveyGrid.Build(Box(38.0, 23.997, 600, 600), o, new[] { 37.98, 23.97 }, 100);
            Assert.AreEqual(6, r.Lanes);
            Assert.IsTrue(r.Track[0].Lon < 23.9985);
        }

        [TestMethod]
        public void PerLaneTriggerIsOnOnlyAlongTheLanes()
        {
            var r = SurveyGrid.Build(Box(38, 22.5, 200, 500), Manual(100, 40, 0), null, 100);
            // lane: start, trigger on, end, trigger off
            CollectionAssert.AreEqual(new[] { 16, 206, 16, 206, 16, 206, 16, 206 }, Cmds(r));
            Assert.AreEqual(40.0, (double)r.Items[1]["p1"]);
            Assert.AreEqual(0.0, (double)r.Items[3]["p1"]);
            Assert.AreEqual(0.0, (double)r.Items.Last["p1"]);
        }

        [TestMethod]
        public void ContinuousTriggerStopsAtTheEnd()
        {
            var o = Manual(100, 40, 0);
            o.BreakStarts = false;
            var r = SurveyGrid.Build(Box(38, 22.5, 200, 500), o, null, 100);
            CollectionAssert.AreEqual(new[] { 16, 206, 16, 16, 16, 206 }, Cmds(r));
            Assert.AreEqual(0.0, (double)r.Items.Last["p1"]);
        }

        [TestMethod]
        public void LeadInAndOvershootLengthenTheLanes()
        {
            var o = Manual(100, 40, 0);
            o.LeadIn1 = 30; o.LeadIn2 = 40; o.Overshoot1 = 50; o.Overshoot2 = 60;
            var r = SurveyGrid.Build(Box(38, 22.5, 200, 500), o, null, 100);
            CollectionAssert.AreEqual(new[] { 16, 16, 206, 16, 206, 16, 16, 16, 206, 16, 206, 16 }, Cmds(r));
            var s = r.Track.Where(p => p.Tag == "S").ToList();
            var e = r.Track.Where(p => p.Tag == "E").ToList();
            Assert.AreEqual(580, D(s[0], e[0]), 3);
            Assert.AreEqual(600, D(s[1], e[1]), 3);
        }

        [TestMethod]
        public void OtherTriggersAndCopterOptions()
        {
            var area = Box(38, 22.5, 100, 200);
            var o = Manual(100, 90, 0);
            o.Trigger = "digicam";
            o.Delay = 2;
            o.HeadingHold = 90;
            var r = SurveyGrid.Build(area, o, null, 100);
            var c = Cmds(r);
            Assert.AreEqual(r.Shots, c.Count(x => x == 203));
            Assert.AreEqual(c.Count(x => x == 16), c.Count(x => x == 115));
            Assert.AreEqual(115, c[0]);
            Assert.AreEqual(2.0, (double)r.Items[1]["p1"]);
            var shutter = r.Items.First(i => (int)i["cmd"] == 203);
            Assert.AreEqual(1.0, (double)shutter["lat"], "shutter is param 5");

            o = Manual(100, 90, 0);
            o.Trigger = "servo";
            r = SurveyGrid.Build(area, o, null, 100);
            CollectionAssert.AreEqual(new[] { 16, 183, 16, 183 }, Cmds(r));
            Assert.AreEqual(1100.0, (double)r.Items[1]["p2"]);
            Assert.AreEqual(1900.0, (double)r.Items[3]["p2"]);

            o.Trigger = "repeat";
            r = SurveyGrid.Build(area, o, null, 100);
            CollectionAssert.AreEqual(new[] { 16, 184, 16, 184 }, Cmds(r));
            Assert.AreEqual(999.0, (double)r.Items[1]["p3"]);

            o.Trigger = "none";
            o.ShotM = 0;
            o.Spline = true;
            o.UseSpeed = true;
            o.Speed = 8;
            o.RestoreSpeed = 12;
            r = SurveyGrid.Build(area, o, null, 100);
            CollectionAssert.AreEqual(new[] { 178, 82, 16, 178 }, Cmds(r));
            Assert.AreEqual(8.0, (double)r.Items[0]["p2"]);
            Assert.AreEqual(12.0, (double)r.Items[3]["p2"]);
        }

        [TestMethod]
        public void SkippingLanesStillFliesThemAll()
        {
            var o = Manual(50, 40, 0);
            o.MinLaneSep = 2;
            var r = SurveyGrid.Build(Box(38, 22.5, 600, 500), o, null, 100);
            Assert.AreEqual(12, r.Lanes);
            var s = r.Track.Where(p => p.Tag == "S").ToList();
            var e = r.Track.Where(p => p.Tag == "E").ToList();
            Assert.IsTrue(D(e[0], s[1]) > 140, "the next lane is 3 spacings away");
            Assert.AreEqual(12, s.Select(p => Math.Round(p.Lon, 5)).Distinct().Count());
        }

        [TestMethod]
        public void CrossGridFliesBothDirections()
        {
            var o = Manual(100, 40, 0);
            o.Pattern = "cross";
            var r = SurveyGrid.Build(Box(38, 22.5, 400, 600), o, null, 100);
            Assert.AreEqual(10, r.Lanes);
            Assert.AreEqual(4 * 600 + 6 * 400, r.Track.Where(p => p.Tag == "S").Zip(r.Track.Where(p => p.Tag == "E"), D).Sum(), 20);
        }

        [TestMethod]
        public void CorridorWorksWithTwoPointsAndStraightBends()
        {
            var o = Manual(50, 40, 0);
            o.Pattern = "corridor";
            o.CorridorW = 100;
            var line = new List<double[]> { new[] { 38.0, 22.5 }, new[] { 38.01, 22.5 } };
            var r = SurveyGrid.Build(line, o, null, 100);
            Assert.AreEqual(3, r.Lanes);
            Assert.AreEqual(1110, D(r.Track.First(), r.Track.First(p => p.Tag == "E")), 2);
            // three points in line: Mission Planner's own corridor puts the bend at 0°N 0°E
            line.Insert(1, new[] { 38.005, 22.5 });
            line.Add(new[] { 38.01, 22.51 });
            r = SurveyGrid.Build(line, o, null, 100);
            Assert.AreEqual(3, r.Lanes);
            Assert.IsTrue(r.Track.All(p => p.Lat > 37.99 && p.Lat < 38.02 && p.Lon > 22.49 && p.Lon < 22.52));
            CollectionAssert.AreEqual(new[] { 16, 206, 16, 16, 16, 206 }, Cmds(r).Take(6).ToArray());
            // home by the far end: start there
            o.StartFrom = "home";
            r = SurveyGrid.Build(line, o, new[] { 38.01, 22.52 }, 100);
            Assert.IsTrue(r.Track[0].Lon > 22.509);
        }

        [TestMethod]
        public void SpiralGoesInwardWithOneTrigger()
        {
            var o = Manual(50, 40, 0);
            o.Pattern = "spiral";
            var r = SurveyGrid.Build(Box(38, 22.5, 400, 400), o, null, 100);
            Assert.IsNull(r.Error);
            var c = Cmds(r);
            Assert.AreEqual(2, c.Count(x => x == 206));
            Assert.AreEqual(206, c.Last());
            Assert.IsTrue(r.Track.Count >= 12);
            o.Laps = 1;
            Assert.IsTrue(SurveyGrid.Build(Box(38, 22.5, 400, 400), o, null, 100).Track.Count <= 5);
        }

        [TestMethod]
        public void PartsShareTheLanesAndCoverThemAll()
        {
            var area = Box(38, 22.5, 1000, 500);
            var o = Manual(100, 50, 0);
            var whole = SurveyGrid.Build(area, o, null, 100);
            o.Split = 3;
            var lanes = 0;
            for (int p = 1; p <= 3; p++)
            {
                o.Part = p;
                var r = SurveyGrid.Build(area, o, null, 100);
                Assert.IsTrue(r.Lanes >= 3 && r.Lanes <= 4);
                Assert.AreEqual("S", r.Track.First().Tag);
                Assert.AreEqual("E", r.Track.Last().Tag);
                Assert.AreEqual(0.0, (double)r.Items.Last["p1"], "trigger off at the end of each part");
                lanes += r.Lanes;
            }

            Assert.AreEqual(whole.Lanes, lanes);
            o.Split = 50;
            StringAssert.Contains(SurveyGrid.Build(area, o, null, 100).Error, "10 parts possible");
            o.Split = 4;
            o.Pattern = "spiral";
            o.Part = 4;
            Assert.AreEqual(4, SurveyGrid.Build(area, o, null, 100).Parts.Count);
        }

        [TestMethod]
        public void RefusesWhatWouldHangOrMakesNoSense()
        {
            Assert.IsNotNull(SurveyGrid.Build(Box(38, 22.5, 50000, 50000), Manual(0.3, 1, 0), null, 100).Error);
            Assert.IsNotNull(SurveyGrid.Build(Box(38, 22.5, 100, 100).Take(2).ToList(), Manual(50, 50, 0), null, 100).Error);
            Assert.IsNotNull(SurveyGrid.Build(Box(38, 22.5, 100, 100), Manual(50, 50, 0), null, -20).Error);
        }

        [TestMethod]
        public void HighGroundShrinksTheOverlap()
        {
            var o = new SurveyOptions { Camera = Cam(), Alt = 100, Overlap = 70, Sidelap = 60, Angle = 0 };
            var r = SurveyGrid.Build(Box(38, 22.5, 600, 600), o, null, 100);
            Func<double, double, double?> hill = (la, lo) => la > 38.003 ? 50 : 0;
            SurveyGrid.Terrain(r, o, 0, hill);
            Assert.AreEqual(50, r.AglMin.Value, 0.01);
            Assert.AreEqual(100, r.AglMax.Value, 0.01);
            Assert.AreEqual(20, r.SidelapMin.Value, 0.01);     // half the height, half the footprint
            Assert.AreEqual(40, r.OverlapMin.Value, 0.01);
            o.Frame = 10;
            r = SurveyGrid.Build(Box(38, 22.5, 600, 600), o, null, 100);
            SurveyGrid.Terrain(r, o, null, hill);
            Assert.AreEqual(60, r.SidelapMin.Value, 0.01);     // terrain following keeps it
            o.Frame = 0;
            o.Alt = 300;
            Assert.AreEqual(275, SurveyGrid.PlanHeight(o, Box(38, 22.5, 600, 600), hill).Value, 0.01);
            Assert.IsNull(SurveyGrid.PlanHeight(o, Box(38, 22.5, 600, 600), (la, lo) => null));
        }

        [TestMethod]
        public void OptionsFromThePageAreHeldToTheirRanges()
        {
            var o = SurveyOptions.FromJson(JObject.Parse("{pattern:'zigzag', alt:-5, angle:-90, overlap:150, sidelap:'x', frame:7, split:3, part:9, trigger:'none', minLaneSep:1.7}"));
            Assert.AreEqual("grid", o.Pattern);
            Assert.AreEqual(1, o.Alt);
            Assert.AreEqual(270, o.Angle.Value);
            Assert.AreEqual(95, o.Overlap);
            Assert.AreEqual(60, o.Sidelap);
            Assert.AreEqual(3, o.Frame);
            Assert.AreEqual(3, o.Part);
            Assert.AreEqual("none", o.Trigger);
            Assert.AreEqual(1, o.MinLaneSep);
            Assert.IsNull(o.Camera);
            Assert.IsNull(SurveyOptions.FromJson(JObject.Parse("{camera:{name:'x', flen:0}}")).Camera);
        }

        [TestMethod]
        public void CameraFilesReadAndSaveInMissionPlannersFormat()
        {
            var xml = "<?xml version=\"1.0\"?><Cameras><Camera><name>Nex7 16mm</name><flen>16</flen><imgh>4000</imgh><imgw>6000</imgw><senh>15.6</senh><senw>23.5</senw></Camera>" +
                      "<Camera><name>broken</name><flen>x</flen></Camera></Cameras>";
            var l = SurveyCamera.Parse(xml, false);
            Assert.AreEqual(1, l.Count);
            Assert.AreEqual(23.5, l[0].SensorW);
            var c = Cam();
            c.Name = "EO pod";
            var two = SurveyCamera.AddTo(xml, c);
            two = SurveyCamera.AddTo(two, c);                  // saving again replaces it
            Assert.AreEqual(1, SurveyCamera.Parse(two, true).Count(x => x.Name == "EO pod"));
            string a = Path.GetTempFileName(), b = Path.GetTempFileName();
            try
            {
                File.WriteAllText(a, xml);
                File.WriteAllText(b, two);
                var all = SurveyCamera.Load(a, b);
                Assert.AreEqual(2, all.Count);
                Assert.IsTrue(all.Single(x => x.Name == "EO pod").User);
                Assert.IsFalse(all.Single(x => x.Name == "Nex7 16mm").User);
            }
            finally
            {
                File.Delete(a);
                File.Delete(b);
            }
        }

        [TestMethod]
        public void SurveyItemsPassTheUploadCodec()
        {
            var o = Manual(100, 90, 0);
            o.Trigger = "digicam";
            var r = SurveyGrid.Build(Box(38, 22.5, 300, 300), o, null, 100);
            var up = MissionPlanner.OpsGCS.WebUI.PlanCodec.BuildUpload(JObject.Parse("{lat:38, lon:22.5, alt:10}"), r.Items);
            Assert.AreEqual(r.Items.Count + 1, up.Count);
            // the shutter value must go out as it is, not as a latitude × 1e7
            Assert.IsFalse(MissionPlanner.Utilities.Locationwp.isLocationCommand(203));
            var json = SurveyGrid.ToJson(r);
            Assert.IsTrue((bool)json["ok"]);
            Assert.AreEqual(r.Shots, ((JArray)json["shots"]).Count);
        }
    }
}
