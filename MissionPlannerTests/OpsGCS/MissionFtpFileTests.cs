using System;
using System.Collections.Generic;
using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class MissionFtpFileTests
    {
        private static List<MissionFileItem> Mission(int n)
        {
            var l = new List<MissionFileItem>();
            for (int i = 0; i <= n; i++)
                l.Add(new MissionFileItem { Command = 16, Frame = (byte)(i == 0 ? 0 : 3), X = 380000000 + i * 1000, Y = 237000000 + i * 1000, Z = 100 + i, P1 = i == 3 ? 5 : 0 });
            return l;
        }

        [TestMethod]
        public void HeaderAndSizeMatchArduPilot()
        {
            var b = MissionFtpFile.Pack(0, Mission(69));
            Assert.AreEqual(10 + 70 * 38, b.Length, "AP_Filesystem_Mission: header + items × MISSION_ITEM_INT_LEN");
            Assert.AreEqual(0x3D, b[0]);
            Assert.AreEqual(0x76, b[1]);
            Assert.AreEqual(0, BitConverter.ToUInt16(b, 2), "data type: mission");
            Assert.AreEqual(0, BitConverter.ToUInt16(b, 4), "options: clear first");
            Assert.AreEqual(0, BitConverter.ToUInt16(b, 6), "start");
            Assert.AreEqual(70, BitConverter.ToUInt16(b, 8));
        }

        [TestMethod]
        public void ItemFieldsSitInWireOrder()
        {
            var b = MissionFtpFile.Pack(0, Mission(3));
            int o = 10 + 3 * 38;   // item 3
            Assert.AreEqual(5f, BitConverter.ToSingle(b, o), "param1");
            Assert.AreEqual(380003000, BitConverter.ToInt32(b, o + 16), "x");
            Assert.AreEqual(237003000, BitConverter.ToInt32(b, o + 20), "y");
            Assert.AreEqual(103f, BitConverter.ToSingle(b, o + 24), "z");
            Assert.AreEqual(3, BitConverter.ToUInt16(b, o + 28), "seq");
            Assert.AreEqual(16, BitConverter.ToUInt16(b, o + 30), "command");
            Assert.AreEqual(3, b[o + 34], "frame");
            Assert.AreEqual(1, b[o + 36], "autocontinue");
            Assert.AreEqual(0, b[o + 37], "mission type");
        }

        [TestMethod]
        public void RoundTrip()
        {
            int t;
            var back = MissionFtpFile.Unpack(MissionFtpFile.Pack(1, Mission(4)), out t);
            Assert.AreEqual(1, t);
            Assert.AreEqual(5, back.Count);
            Assert.AreEqual(380002000, back[2].X);
            Assert.AreEqual(102f, back[2].Z);
        }

        [TestMethod]
        public void EmptyItemIsRefusedHere()
        {
            var l = Mission(2);
            l[1] = new MissionFileItem { Autocontinue = 0 };
            Assert.ThrowsException<ArgumentException>(() => MissionFtpFile.Pack(0, l));
        }

        [TestMethod]
        public void FileNames()
        {
            Assert.AreEqual("@MISSION/mission.dat", MissionFtpFile.FileName(0));
            Assert.AreEqual("@MISSION/fence.dat", MissionFtpFile.FileName(1));
            Assert.AreEqual("@MISSION/rally.dat", MissionFtpFile.FileName(2));
        }

        [TestMethod]
        public void FewerRoundTripsThanOnePerItem()
        {
            var n = MissionFtpFile.Pack(0, Mission(69)).Length;
            Assert.IsTrue(MissionFtpFile.RoundTrips(n, 80) < 71, "80-byte chunks beat one request per item");
        }
    }
}
