using System;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>Terrain warning settings (opsgcs.json "Terrain").</summary>
    public class TerrainWarnConfig
    {
        /// <summary>Off turns the FLY terrain warnings off.</summary>
        public bool Enabled { get; set; } = true;

        /// <summary>How far ahead the present track and climb rate are projected, seconds.</summary>
        public double LookaheadSec { get; set; } = 30;

        /// <summary>Projected ground contact within this time: WARNING. Beyond it (within the look-ahead): CAUTION.</summary>
        public double WarnSec { get; set; } = 15;

        /// <summary>Clearance under which a projected point counts as too low (caution), metres above the ground.</summary>
        public double ClearanceM { get; set; } = 30;

        /// <summary>Below this height above the ground the vehicle is treated as on the ground (no projection), metres.</summary>
        public double GroundM { get; set; } = 8;

        /// <summary>Height above the ground that makes a vehicle "airborne" for the impact check, metres.</summary>
        public double AirborneM { get; set; } = 20;

        /// <summary>
        /// Vehicles (MAVLink system ids, comma-separated; "*" = all) that escape by themselves on a terrain WARNING:
        /// after EscapeDelaySec without a cancel, ORBIT on the clear side at the radius the maximum bank allows, or
        /// HOLD when no such circle is clear (decision 14 Dec). Empty = alert only. Engineer setting.
        /// </summary>
        public string EscapeSysids { get; set; } = "";

        /// <summary>Countdown before the automatic escape, seconds; the operator can cancel it in FLY.</summary>
        public double EscapeDelaySec { get; set; } = 5;

        public bool EscapeFor(int sysid)
        {
            var s = (EscapeSysids ?? "").Trim();
            if (s.Length == 0)
                return false;
            if (s == "*")
                return true;
            foreach (var p in s.Split(new[] { ',', ' ', ';' }, StringSplitOptions.RemoveEmptyEntries))
            {
                int n;
                if (int.TryParse(p, out n) && n == sysid)
                    return true;
            }

            return false;
        }
    }

    public enum TerrainLevel
    {
        None = 0,
        Caution = 1,
        Warning = 2,
        Impact = 3
    }

    public class TerrainVerdict
    {
        public TerrainLevel Level;
        public string Text;

        /// <summary>Height above the ground under the vehicle, metres; null without terrain data.</summary>
        public double? AglM;

        /// <summary>Seconds to projected ground contact; null when none within the look-ahead.</summary>
        public double? ContactSec;

        public static readonly TerrainVerdict None = new TerrainVerdict { Level = TerrainLevel.None };
    }

    /// <summary>
    /// Terrain proximity for FLY: projects the present course, ground speed and climb rate over the look-ahead
    /// against SRTM terrain, and flags a likely ground impact (an airborne vehicle stopped at ground level outside a
    /// landing mode). Pure: the caller supplies terrain and keeps the "was airborne" memory.
    /// </summary>
    public static class TerrainWarning
    {
        public class Input
        {
            public bool Armed;
            public double Lat, Lon, AltAmsl;

            /// <summary>Direction of travel, degrees true (heading when no course over ground is known).</summary>
            public double CourseDeg;

            public double GroundSpeedMs;

            /// <summary>Climb rate, m/s, positive up.</summary>
            public double ClimbMs;

            public string Mode;

            /// <summary>The vehicle was airborne (at least AirborneM above the ground) in the last minute.</summary>
            public bool WasAirborne;

            /// <summary>Rovers and boats live on the ground: no terrain warnings.</summary>
            public bool GroundVehicle;

            /// <summary>Copters and QuadPlanes in a Q mode hover: stopped close to the ground is normal for them.</summary>
            public bool CanHover;
        }

        public static TerrainVerdict Evaluate(Input v, TerrainWarnConfig cfg, Func<double, double, double?> terrain)
        {
            if (v == null || terrain == null)
                return TerrainVerdict.None;
            cfg = cfg ?? new TerrainWarnConfig();
            if (!cfg.Enabled || !v.Armed || v.GroundVehicle)
                return TerrainVerdict.None;

            var g0 = terrain(v.Lat, v.Lon);
            if (!g0.HasValue)
                return TerrainVerdict.None;
            var agl = v.AltAmsl - g0.Value;
            var landing = IsLandingMode(v.Mode);

            if (agl < cfg.GroundM)
            {
                // at ground level: an airborne vehicle that is now stopped there, not landing, has probably hit the ground
                if (v.WasAirborne && !landing && !v.CanHover && v.GroundSpeedMs < 1.5 && Math.Abs(v.ClimbMs) < 1.0)
                    return new TerrainVerdict
                    {
                        Level = TerrainLevel.Impact, AglM = agl, ContactSec = 0,
                        Text = "Possible ground impact: stopped at " + Fmt(agl) + " m above the ground, mode " + (v.Mode ?? "?").ToUpperInvariant()
                    };
                return new TerrainVerdict { Level = TerrainLevel.None, AglM = agl };
            }

            var step = 1.0;
            double? low = null, contact = null;
            double lowClear = double.MaxValue;
            for (var t = step; t <= cfg.LookaheadSec + 1e-9; t += step)
            {
                double lat, lon;
                ZoneGeo.Destination(v.Lat, v.Lon, v.CourseDeg, Math.Max(0, v.GroundSpeedMs) * t, out lat, out lon);
                var g = terrain(lat, lon);
                if (!g.HasValue)
                    continue;
                var clear = v.AltAmsl + v.ClimbMs * t - g.Value;
                if (clear < lowClear)
                    lowClear = clear;
                if (clear <= 0 && !contact.HasValue)
                {
                    contact = t;
                    break;
                }

                if (clear < cfg.ClearanceM && !low.HasValue)
                    low = t;
            }

            // landing modes descend to the ground on purpose: only a contact before the landing point matters,
            // and that cannot be told apart from the landing itself, so they get no projection warnings
            if (landing)
                return new TerrainVerdict { Level = TerrainLevel.None, AglM = agl };

            if (contact.HasValue)
            {
                var lvl = contact.Value <= cfg.WarnSec ? TerrainLevel.Warning : TerrainLevel.Caution;
                return new TerrainVerdict
                {
                    Level = lvl, AglM = agl, ContactSec = contact,
                    Text = "TERRAIN: ground contact in " + Fmt(contact.Value) + " s on present track · " + Fmt(agl) + " m above the ground"
                };
            }

            if (agl < cfg.ClearanceM || low.HasValue)
                return new TerrainVerdict
                {
                    Level = TerrainLevel.Caution, AglM = agl,
                    Text = "Terrain clearance " + Fmt(Math.Min(agl, lowClear)) + " m " + (agl < cfg.ClearanceM ? "now" : "in " + Fmt(low.Value) + " s") +
                           " (below " + Fmt(cfg.ClearanceM) + " m)"
                };
            return new TerrainVerdict { Level = TerrainLevel.None, AglM = agl };
        }

        public static bool IsLandingMode(string mode)
        {
            if (string.IsNullOrEmpty(mode))
                return false;
            var m = mode.ToUpperInvariant();
            return m.Contains("LAND") || m == "QRTL";
        }

        private static string Fmt(double v)
        {
            return Math.Round(v).ToString("0", System.Globalization.CultureInfo.InvariantCulture);
        }
    }
}
