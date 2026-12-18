using System;
using System.Collections.Generic;
using System.IO;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>One item in MISSION_ITEM_INT form: positions already in 1e-7 degrees for position commands.</summary>
    public sealed class MissionFileItem
    {
        public ushort Seq, Command;
        public byte Frame, Current, Autocontinue = 1;
        public int X, Y;
        public float Z, P1, P2, P3, P4;
    }

    /// <summary>
    /// ArduPilot's mission files over MAVFTP (@MISSION/mission.dat, fence.dat, rally.dat; AP_Filesystem_Mission). A 10-byte header
    /// (magic 0x763D, MAV_MISSION_TYPE, options, first item, item count, each uint16 little-endian), then each item as the 38-byte
    /// packed MISSION_ITEM_INT payload in wire order. The vehicle applies the whole file when the session is closed, so the
    /// transfer is a few large packets instead of a request and an answer per item. Pure.
    /// </summary>
    public static class MissionFtpFile
    {
        public const ushort Magic = 0x763D;
        public const int HeaderLen = 10;
        public const int ItemLen = 38;   // MAVLINK_MSG_ID_MISSION_ITEM_INT_LEN, mission_type included

        /// <summary>MAV_MISSION_TYPE: 0 mission, 1 fence, 2 rally.</summary>
        public static string FileName(int missionType)
        {
            switch (missionType)
            {
                case 0: return "@MISSION/mission.dat";
                case 1: return "@MISSION/fence.dat";
                case 2: return "@MISSION/rally.dat";
                default: throw new ArgumentException("no mission file for type " + missionType);
            }
        }

        /// <summary>
        /// The whole list as one file (options 0, start 0: the vehicle replaces what it holds of this type). A mission keeps home at
        /// item 0, as the vehicle lists it when the file is read.
        /// </summary>
        public static byte[] Pack(int missionType, IList<MissionFileItem> items)
        {
            if (items == null)
                throw new ArgumentNullException("items");
            if (items.Count > ushort.MaxValue - 1)
                throw new ArgumentException("too many items for one file");
            using (var ms = new MemoryStream(HeaderLen + items.Count * ItemLen))
            using (var w = new BinaryWriter(ms))
            {
                w.Write(Magic);
                w.Write((ushort)missionType);
                w.Write((ushort)0);
                w.Write((ushort)0);
                w.Write((ushort)items.Count);
                for (int i = 0; i < items.Count; i++)
                {
                    var it = items[i];
                    if (it.Command == 0 && it.X == 0 && it.Y == 0)
                        throw new ArgumentException("item " + i + " is empty: the vehicle refuses a file with an all-zero item");
                    w.Write(it.P1);
                    w.Write(it.P2);
                    w.Write(it.P3);
                    w.Write(it.P4);
                    w.Write(it.X);
                    w.Write(it.Y);
                    w.Write(it.Z);
                    w.Write((ushort)i);   // the file position is the item number
                    w.Write(it.Command);
                    w.Write((byte)0);     // target_system
                    w.Write((byte)0);     // target_component
                    w.Write(it.Frame);
                    w.Write(it.Current);
                    w.Write(it.Autocontinue);
                    w.Write((byte)missionType);
                }

                w.Flush();
                return ms.ToArray();
            }
        }

        /// <summary>Reads a file back (the vehicle's own read format, or <see cref="Pack"/>): type and items. Throws on a bad header.</summary>
        public static List<MissionFileItem> Unpack(byte[] data, out int missionType)
        {
            if (data == null || data.Length < HeaderLen)
                throw new ArgumentException("shorter than the header");
            using (var r = new BinaryReader(new MemoryStream(data)))
            {
                if (r.ReadUInt16() != Magic)
                    throw new ArgumentException("not a mission file");
                missionType = r.ReadUInt16();
                r.ReadUInt16();
                r.ReadUInt16();
                int n = r.ReadUInt16();
                if (data.Length < HeaderLen + n * ItemLen)
                    throw new ArgumentException("the file holds fewer items than its header says");
                var l = new List<MissionFileItem>(n);
                for (int i = 0; i < n; i++)
                {
                    var it = new MissionFileItem { P1 = r.ReadSingle(), P2 = r.ReadSingle(), P3 = r.ReadSingle(), P4 = r.ReadSingle(), X = r.ReadInt32(), Y = r.ReadInt32(), Z = r.ReadSingle() };
                    it.Seq = r.ReadUInt16();
                    it.Command = r.ReadUInt16();
                    r.ReadByte();
                    r.ReadByte();
                    it.Frame = r.ReadByte();
                    it.Current = r.ReadByte();
                    it.Autocontinue = r.ReadByte();
                    r.ReadByte();
                    l.Add(it);
                }

                return l;
            }
        }

        /// <summary>Round trips at a given FTP chunk size, both ways (each write is acknowledged): open, writes, close.</summary>
        public static int RoundTrips(int bytes, int chunk)
        {
            return 3 + (bytes + chunk - 1) / Math.Max(1, chunk);
        }
    }
}
