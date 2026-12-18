using System.Collections.Generic;
using System.Linq;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class MissionEditTests
    {
        private static MissionItemKey Wp(double lat, double lon, double alt = 100)
        {
            return new MissionItemKey { Cmd = 16, Frame = 3, Lat = lat, Lon = lon, Alt = alt };
        }

        /// <summary>Home plus n waypoints along a line.</summary>
        private static List<MissionItemKey> Mission(int n)
        {
            var l = new List<MissionItemKey> { new MissionItemKey { Cmd = 16, Frame = 0, Lat = 38.0, Lon = 23.7, Alt = 120 } };
            for (int i = 1; i <= n; i++)
                l.Add(Wp(38.0 + i * 0.001, 23.7 + i * 0.001));
            return l;
        }

        private static List<MissionItemKey> Copy(List<MissionItemKey> m)
        {
            return m.Select(x => new MissionItemKey { Cmd = x.Cmd, Frame = x.Frame, Lat = x.Lat, Lon = x.Lon, Alt = x.Alt, P1 = x.P1, P2 = x.P2, P3 = x.P3, P4 = x.P4 }).ToList();
        }

        [TestMethod]
        public void OnlyAnArmedVehicleInAutoIsAnInFlightEdit()
        {
            Assert.IsTrue(MissionEdit.InFlightAuto(true, "AUTO"));
            Assert.IsTrue(MissionEdit.InFlightAuto(true, "Auto"));
            Assert.IsFalse(MissionEdit.InFlightAuto(false, "AUTO"));
            Assert.IsFalse(MissionEdit.InFlightAuto(true, "LOITER"));
            var p = MissionEdit.Plan(Mission(5), Mission(5), 3, false);
            Assert.AreEqual(MissionEditMethod.Full, p.Method);
        }

        [TestMethod]
        public void UnchangedMissionSendsNothing()
        {
            var p = MissionEdit.Plan(Mission(69), Mission(69), 10, true);
            Assert.AreEqual(MissionEditMethod.None, p.Method);
            Assert.AreEqual(0, p.ItemsSent);
        }

        [TestMethod]
        public void MovingOneWaypointSendsOnlyThatOne()
        {
            var v = Mission(69);
            var d = Copy(v);
            d[40].Lat += 0.0005;
            var p = MissionEdit.Plan(v, d, 10, true);
            Assert.AreEqual(MissionEditMethod.Partial, p.Method);
            Assert.AreEqual(1, p.Ranges.Count);
            CollectionAssert.AreEqual(new[] { 40, 40 }, p.Ranges[0]);
            Assert.AreEqual(1, p.ItemsSent);
            Assert.IsFalse(p.ResendCurrent);
            Assert.AreEqual(10, p.NewCurrent);
        }

        [TestMethod]
        public void NearbyChangesShareOneRangeFarOnesDoNot()
        {
            var v = Mission(69);
            var d = Copy(v);
            d[20].Alt = 150;
            d[23].Alt = 150;   // two unchanged items between: merged
            d[50].Alt = 150;   // far: its own range
            var p = MissionEdit.Plan(v, d, 5, true);
            Assert.AreEqual(2, p.Ranges.Count);
            CollectionAssert.AreEqual(new[] { 20, 23 }, p.Ranges[0]);
            CollectionAssert.AreEqual(new[] { 50, 50 }, p.Ranges[1]);
            Assert.AreEqual(5, p.ItemsSent);
        }

        [TestMethod]
        public void EditingTheActiveWaypointResendsCurrent()
        {
            var v = Mission(10);
            var d = Copy(v);
            d[4].Lon += 0.002;
            var p = MissionEdit.Plan(v, d, 4, true);
            Assert.AreEqual(MissionEditMethod.Partial, p.Method);
            Assert.IsTrue(p.ResendCurrent, "Plane does not notice its active item changed");
            Assert.AreEqual(4, p.NewCurrent);
        }

        [TestMethod]
        public void HomeIsNeverSentInAPartialWrite()
        {
            var v = Mission(10);
            var d = Copy(v);
            d[0].Alt = 999;   // the vehicle sets home itself
            d[2].Alt = 140;
            var p = MissionEdit.Plan(v, d, 1, true);
            Assert.IsTrue(p.Ranges.All(r => r[0] >= 1));
            Assert.AreEqual(1, p.ItemsSent);
        }

        [TestMethod]
        public void InsertOrDeleteHoldsAndRewrites()
        {
            var v = Mission(10);
            var d = Copy(v);
            d.Insert(6, Wp(38.5, 23.9));
            var p = MissionEdit.Plan(v, d, 3, true);
            Assert.AreEqual(MissionEditMethod.HoldAndRewrite, p.Method);
            Assert.AreEqual(6, p.FirstChange);
            Assert.AreEqual(d.Count, p.ItemsSent);
            Assert.AreEqual(3, p.NewCurrent, "a change ahead of the vehicle leaves its target alone");

            var del = Copy(v);
            del.RemoveAt(8);
            var q = MissionEdit.Plan(v, del, 3, true);
            Assert.AreEqual(MissionEditMethod.HoldAndRewrite, q.Method);
            Assert.AreEqual(3, q.NewCurrent);
        }

        [TestMethod]
        public void ChangeBehindTheVehicleKeepsItsTarget()
        {
            var v = Mission(10);
            var d = Copy(v);
            d.Insert(2, Wp(38.5, 23.9));            // behind: already flown
            var p = MissionEdit.Plan(v, d, 6, true);
            Assert.AreEqual(7, p.NewCurrent, "old item 6 is now item 7");

            var del = Copy(v);
            del.RemoveAt(2);
            var q = MissionEdit.Plan(v, del, 6, true);
            Assert.AreEqual(5, q.NewCurrent, "old item 6 is now item 5");
        }

        [TestMethod]
        public void InsertAtTheTargetFliesTheNewPointFirst()
        {
            var v = Mission(10);
            var d = Copy(v);
            d.Insert(6, Wp(38.5, 23.9));
            var p = MissionEdit.Plan(v, d, 6, true);
            Assert.AreEqual(6, p.NewCurrent, "the inserted point is not skipped");
        }

        [TestMethod]
        public void DeletingTheTargetGoesToTheNextOne()
        {
            var v = Mission(10);
            var d = Copy(v);
            d.RemoveAt(6);
            var p = MissionEdit.Plan(v, d, 6, true);
            Assert.AreEqual(6, p.NewCurrent);
            Assert.IsTrue(d[6].Same(v[7]));
        }

        [TestMethod]
        public void DeletingBehindAndTheTargetGoesToItsSuccessor()
        {
            var v = Mission(10);
            var d = Copy(v);
            d.RemoveAt(6);   // the target
            d.RemoveAt(2);   // behind
            var p = MissionEdit.Plan(v, d, 6, true);
            Assert.IsTrue(d[p.NewCurrent].Same(v[7]), "old item 7 follows the deleted target");
        }

        [TestMethod]
        public void TruncatingPastTheTargetNeverPointsPastTheEnd()
        {
            var v = Mission(10);
            var d = Copy(v).Take(5).ToList();
            var p = MissionEdit.Plan(v, d, 8, true);
            Assert.IsTrue(p.NewCurrent >= 1 && p.NewCurrent <= d.Count - 1);
        }

        [TestMethod]
        public void SameToleratesTheIntegerStep()
        {
            var a = Wp(38.1234567, 23.7654321);
            var b = Wp(38.12345671, 23.76543209);
            Assert.IsTrue(a.Same(b));
            b.Alt += 0.5;
            Assert.IsFalse(a.Same(b));
        }

        [TestMethod]
        public void ReadBackMismatchesAreListed()
        {
            var d = Mission(5);
            var back = new Dictionary<int, MissionItemKey> { { 2, Copy(d)[2] }, { 3, Wp(0, 0) } };
            CollectionAssert.AreEqual(new List<int> { 3 }, MissionEdit.Mismatches(back, d));
        }

        [TestMethod]
        public void ReadBackIgnoresParametersTheAutopilotDropped()
        {
            var d = Mission(3);
            d[2].P2 = 5;   // acceptance radius the autopilot may store as 0
            var r = Copy(d);
            r[2].P2 = 0;
            Assert.AreEqual(0, MissionEdit.Mismatches(new Dictionary<int, MissionItemKey> { { 2, r[2] } }, d).Count);
        }
    }
}
