using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>What the web SIM screen asks for.</summary>
    public class SimRequest
    {
        public string Model = "plane";        // plane | quadplane | copter | heli | rover
        public string Version = "stable";     // stable | beta | dev | local (no download)
        public double Lat, Lon, AltAmsl;
        public int Heading;
        public int Count = 1;
        public int Speedup = 1;
        public bool Wipe;
    }

    /// <summary>One simulator process: its folder, arguments and the TCP port it serves MAVLink on.</summary>
    public class SimInstance
    {
        public int Index;
        public int SysId;
        public int TcpPort;
        public double Lat, Lon;
        public string DirName;
        public string Args;
        public string IdentityParm;
    }

    /// <summary>One SITL model: the executable, the -M frame, the default-parameter key and its stable folder.</summary>
    public class SimModel
    {
        public string Id, Label, Exe, Frame, DefaultsKey, StableDir;
        /// <summary>Simulated battery (BATT_CAPACITY and SIM_BATT_CAP_AH): the firmware default 3300 mAh empties a
        /// QuadPlane in a few minutes of hover, so every sim showed BATT 0 % (15 Dec).</summary>
        public int BattMah = 16000;
    }

    /// <summary>
    /// Plans a software-in-the-loop run the way Mission Planner's SIMULATION screen does (same ArduPilot builds
    /// from firmware.ardupilot.org, same -M models, one --instance per vehicle on TCP 5760 + 10 i), without its UI.
    /// Pure, so the arguments and positions are unit-tested.
    /// </summary>
    public static class SimPlan
    {
        public const int MaxCount = 10;
        public const int BasePort = 5760;
        public const double SpacingM = 20;
        public const string BaseUrl = "https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/";

        public static readonly SimModel[] Models =
        {
            new SimModel { Id = "plane", Label = "Plane", Exe = "ArduPlane", Frame = "plane", DefaultsKey = "plane", StableDir = "PlaneStable/" },
            new SimModel { Id = "quadplane", Label = "QuadPlane", Exe = "ArduPlane", Frame = "quadplane", DefaultsKey = "quadplane", StableDir = "PlaneStable/", BattMah = 30000 },
            new SimModel { Id = "copter", Label = "Copter", Exe = "ArduCopter", Frame = "+", DefaultsKey = "+", StableDir = "CopterStable/", BattMah = 10000 },
            new SimModel { Id = "heli", Label = "Heli", Exe = "ArduHeli", Frame = "heli", DefaultsKey = "heli", StableDir = "CopterStable/", BattMah = 10000 },
            new SimModel { Id = "rover", Label = "Rover", Exe = "ArduRover", Frame = "rover", DefaultsKey = "rover", StableDir = "RoverStable/", BattMah = 20000 }
        };

        public static readonly string[] CygwinDlls =
        {
            "cygatomic-1.dll", "cyggcc_s-1.dll", "cyggcc_s-seh-1.dll", "cyggomp-1.dll", "cygiconv-2.dll",
            "cygintl-8.dll", "cygquadmath-0.dll", "cygssp-0.dll", "cygstdc++-6.dll", "cygwin1.dll"
        };

        public static SimModel Model(string id)
        {
            foreach (var m in Models)
                if (string.Equals(m.Id, id, StringComparison.OrdinalIgnoreCase))
                    return m;
            return null;
        }

        /// <summary>Folder URL for the build, or null for "local" (use what is already downloaded).</summary>
        public static string DownloadBase(SimModel m, string version)
        {
            switch ((version ?? "").ToLowerInvariant())
            {
                case "stable": return BaseUrl + m.StableDir;
                case "beta": return BaseUrl + "Beta/";
                case "dev": return BaseUrl;
                default: return null;
            }
        }

        /// <summary>Null when the request can run; otherwise why not.</summary>
        public static string Validate(SimRequest r)
        {
            if (r == null)
                return "no request";
            if (Model(r.Model) == null)
                return "unknown vehicle '" + r.Model + "'";
            var v = (r.Version ?? "").ToLowerInvariant();
            if (v != "stable" && v != "beta" && v != "dev" && v != "local")
                return "unknown firmware '" + r.Version + "'";
            if (double.IsNaN(r.Lat) || double.IsNaN(r.Lon) || Math.Abs(r.Lat) > 85 || Math.Abs(r.Lon) > 180 || (r.Lat == 0 && r.Lon == 0))
                return "set a home position";
            if (r.Count < 1 || r.Count > MaxCount)
                return "vehicles must be 1 to " + MaxCount;
            if (r.Speedup < 1 || r.Speedup > 20)
                return "speed must be 1 to 20";
            return null;
        }

        /// <summary>
        /// One instance per vehicle. Vehicle i (0-based) gets SYSID i + 1, TCP 5760 + 10 i and a home 20 m
        /// abreast of the first, to the right of the heading, so they line up for take-off.
        /// </summary>
        public static List<SimInstance> Build(SimRequest r, string defaultsFile)
        {
            var m = Model(r.Model);
            var inv = CultureInfo.InvariantCulture;
            var list = new List<SimInstance>();
            for (var i = 0; i < r.Count; i++)
            {
                double lat, lon;
                Offset(r.Lat, r.Lon, r.Heading + 90, i * SpacingM, out lat, out lon);
                var home = string.Format(inv, "{0:0.0000000},{1:0.0000000},{2:0.0},{3}", lat, lon, r.AltAmsl, r.Heading);
                var defaults = string.IsNullOrEmpty(defaultsFile) ? "identity.parm" : defaultsFile + ",identity.parm";
                var args = new StringBuilder();
                args.AppendFormat(inv, "-M{0} -s{1} --home {2} --instance {3} --serial0 tcp:0 --defaults \"{4}\"",
                    m.Frame, r.Speedup, home, i, defaults);
                if (r.Wipe)
                    args.Append(" --wipe");

                list.Add(new SimInstance
                {
                    Index = i,
                    SysId = i + 1,
                    TcpPort = BasePort + 10 * i,
                    Lat = lat,
                    Lon = lon,
                    DirName = m.Id + (i + 1),
                    Args = args.ToString(),
                    IdentityParm = string.Format(inv, "SERIAL0_PROTOCOL=2\r\nSYSID_THISMAV={0}\r\nMAV_SYSID={0}\r\nBATT_MONITOR=4\r\nBATT_CAPACITY={1}\r\nSIM_BATT_CAP_AH={2:0.0}\r\n", i + 1, m.BattMah, m.BattMah / 1000.0)
                });
            }

            return list;
        }

        /// <summary>Destination along a bearing on a sphere (good to centimetres over these distances).</summary>
        public static void Offset(double lat, double lon, double bearingDeg, double distM, out double lat2, out double lon2)
        {
            const double R = 6371008.8;
            var d = distM / R;
            var b = bearingDeg * Math.PI / 180;
            var p1 = lat * Math.PI / 180;
            var l1 = lon * Math.PI / 180;
            var p2 = Math.Asin(Math.Sin(p1) * Math.Cos(d) + Math.Cos(p1) * Math.Sin(d) * Math.Cos(b));
            var l2 = l1 + Math.Atan2(Math.Sin(b) * Math.Sin(d) * Math.Cos(p1), Math.Cos(d) - Math.Sin(p1) * Math.Sin(p2));
            lat2 = p2 * 180 / Math.PI;
            lon2 = ((l2 * 180 / Math.PI) + 540) % 360 - 180;
        }
    }
}
