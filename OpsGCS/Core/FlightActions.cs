using System.Linq;
using System;
using System.Collections.Generic;
using System.Globalization;

namespace MissionPlanner.OpsGCS.Core
{
    public enum VehicleClass
    {
        Plane,
        Copter,
        Rover,
        Other
    }

    /// <summary>What the host knows about the target vehicle when an action arrives.</summary>
    public class ActionContext
    {
        public VehicleClass Class;
        public bool Connected;
        public bool Armed;
        public bool InAir;
        public string Mode = "";
        public int MissionCount;     // includes home (item 0)
        public bool Engineer;
        public int MavType;          // MAV_TYPE from the heartbeat (VTOL 19..25)
    }

    /// <summary>
    /// Vehicle actions offered by the web ACTIONS panel (arm, takeoff, mission start, set WP, speed,
    /// altitude, and the engineer-only ones). Pure: decides whether a request may be sent and with
    /// which value; the plugin does the MAVLink part. The page shows the same rules, but the host
    /// decides.
    /// </summary>
    public static class FlightActions
    {
        public const string Arm = "arm";
        public const string Disarm = "disarm";
        public const string Takeoff = "takeoff";
        public const string MissionStart = "missionStart";
        public const string SetWp = "setWp";
        public const string Speed = "speed";
        public const string Alt = "alt";
        public const string Reboot = "reboot";
        public const string CalBaro = "calBaro";
        public const string OrbitRadius = "orbitRadius";
        public const string RtlAlt = "rtlAlt";
        public const string GimbalLock = "gimbalLock";
        public const string GimbalFollow = "gimbalFollow";
        public const string Goto = "goto";
        public const string Roi = "roi";
        public const string RoiNone = "roiNone";
        public const string Orbit = "orbit";
        public const string Land = "land";
        public const string LandAt = "landAt";

        public static readonly string[] All =
        {
            Arm, Disarm, Takeoff, MissionStart, SetWp, Speed, Alt, Reboot, CalBaro, OrbitRadius, RtlAlt, GimbalLock, GimbalFollow, Goto,
            Roi, RoiNone, Orbit, Land, LandAt
        };

        private static readonly HashSet<string> EngineerOnly = new HashSet<string> { Reboot, CalBaro };

        public const double TakeoffMinM = 2, TakeoffMaxM = 300;
        public const double SpeedMinMs = 1, SpeedMaxMs = 60;
        public const double AltMinM = 5, AltMaxM = 3000;
        public const double OrbitMinM = 10, OrbitMaxM = 5000;
        public const double RtlMinM = 10, RtlMaxM = 3000;
        public const double GotoMaxKm = 50;

        /// <summary>
        /// How an aircraft lands from where it is. Copter: LAND mode (straight down). QuadPlane (a VTOL MAV_TYPE,
        /// 19..25): LOITER to QLAND (circles down in plane mode to Q_RTL_ALT, then lands vertically at the circle's
        /// centre). Fixed-wing plane: it cannot land where it is; DO_LAND_START sends it to the landing approach in
        /// its mission (DO_LAND_START ... NAV_LAND), refused when there is none.
        /// </summary>
        public static string LandHow(VehicleClass cls, int mavType)
        {
            if (cls == VehicleClass.Copter)
                return "LAND";
            if (cls == VehicleClass.Plane)
                return IsVtol(mavType) ? "LOITER2QLAND" : "DO_LAND_START";
            return null;
        }

        /// <summary>MAV_TYPE 19..25: a VTOL (ArduPlane with Q_ENABLE reports one of these).</summary>
        public static bool IsVtol(int mavType)
        {
            return mavType >= 19 && mavType <= 25;
        }

        /// <summary>A mode name from the vehicle's list matched loosely ("LOITER2QLAND", "Loiter to QLand").</summary>
        public static string FindMode(IEnumerable<string> modes, params string[] wanted)
        {
            Func<string, string> n = x => new string((x ?? "").ToUpperInvariant().Where(char.IsLetterOrDigit).ToArray()).Replace("TO", "2");
            var list = (modes ?? Enumerable.Empty<string>()).ToList();
            foreach (var w in wanted)
            {
                var hit = list.FirstOrDefault(m => n(m) == n(w));
                if (hit != null)
                    return hit;
            }

            return null;
        }

        /// <summary>Vehicle class from Mission Planner's firmware name (ArduPlane, ArduCopter2, ArduRover, ...).</summary>
        public static VehicleClass Classify(string firmware)
        {
            var f = (firmware ?? "").ToLowerInvariant();
            if (f.Contains("plane"))
                return VehicleClass.Plane;
            if (f.Contains("copter") || f.Contains("heli"))
                return VehicleClass.Copter;
            if (f.Contains("rover") || f.Contains("boat"))
                return VehicleClass.Rover;
            return VehicleClass.Other;
        }

        /// <summary>Airborne guess for the disarm guard: armed and above 3 m or moving faster than 3 m/s.</summary>
        public static bool LooksAirborne(bool armed, double relAltM, double groundSpeedMs, VehicleClass c)
        {
            if (!armed)
                return false;
            if (c == VehicleClass.Rover)
                return false;
            return relAltM > 3 || groundSpeedMs > 3;
        }

        /// <summary>
        /// Null when the action may be sent; otherwise the reason it is refused, worded for the
        /// operator. <paramref name="value"/> is normalised (rounded WP index, range-checked number).
        /// </summary>
        public static string Check(string act, ref double value, bool force, ActionContext c)
        {
            if (c == null || !c.Connected)
                return "vehicle not connected";
            if (Array.IndexOf(All, act) < 0)
                return "unknown action '" + act + "'";
            if (EngineerOnly.Contains(act) && !c.Engineer)
                return "engineer only";
            if (force && !c.Engineer)
                return "force is engineer only";
            if (force && act != Arm && act != Disarm)
                return "force applies to arm and disarm only";

            switch (act)
            {
                case Arm:
                    if (c.Armed)
                        return "already armed";
                    return null;

                case Disarm:
                    if (!c.Armed)
                        return "already disarmed";
                    if (c.InAir && !force)
                        return "vehicle looks airborne; land first (engineer: force disarm)";
                    return null;

                case Takeoff:
                    if (c.Class != VehicleClass.Copter)
                        return c.Class == VehicleClass.Plane
                            ? "Plane: use TAKEOFF mode or a mission starting with TAKEOFF"
                            : "takeoff is for multirotors";
                    if (!c.Armed)
                        return "arm first";
                    if (c.InAir)
                        return "already airborne";
                    return Range(ref value, TakeoffMinM, TakeoffMaxM, "takeoff altitude", "m");

                case MissionStart:
                    if (c.MissionCount < 2)
                        return "no mission on the vehicle";
                    if (!c.Armed)
                        return "arm first";
                    return null;

                case SetWp:
                    if (c.MissionCount < 2)
                        return "no mission on the vehicle";
                    value = Math.Round(value);
                    if (value < 1 || value > c.MissionCount - 1)
                        return "waypoint must be 1 to " + (c.MissionCount - 1);
                    return null;

                case Speed:
                    return Range(ref value, SpeedMinMs, SpeedMaxMs, "speed", "m/s");

                case Alt:
                    if (c.Class == VehicleClass.Rover)
                        return "no altitude on a rover or boat";
                    if (c.Class == VehicleClass.Copter && !string.Equals(c.Mode, "GUIDED", StringComparison.OrdinalIgnoreCase))
                        return "Copter: altitude change works in GUIDED; switch mode first";
                    if (!c.Armed)
                        return "arm first";
                    return Range(ref value, AltMinM, AltMaxM, "altitude", "m");

                case Reboot:
                case CalBaro:
                    if (c.Armed)
                        return "disarm first";
                    return null;

                // in-flight settings: change what the current mode (mission included) uses from now on
                case OrbitRadius:
                    return Range(ref value, OrbitMinM, OrbitMaxM, "orbit radius", "m");

                case RtlAlt:
                    if (c.Class == VehicleClass.Rover)
                        return "no return altitude on a rover or boat";
                    return Range(ref value, RtlMinM, RtlMaxM, "return altitude", "m");

                case GimbalLock:
                case GimbalFollow:
                    return null;

                case Roi:
                case RoiNone:
                    return null;

                case LandAt:
                    // copter: GO TO the point, then LAND; QuadPlane: there, then LOITER to QLAND (circles down over it)
                    if (c.Class == VehicleClass.Copter || (c.Class == VehicleClass.Plane && IsVtol(c.MavType)))
                        return !c.Armed ? "not armed: already down" : !c.InAir ? "airborne vehicles only" : null;
                    return c.Class == VehicleClass.Plane ? "a fixed-wing plane lands only on its mission approach: use LAND HERE" : "land is for aircraft";

                case Land:
                    if (c.Class == VehicleClass.Rover || c.Class == VehicleClass.Other)
                        return "land is for aircraft";
                    if (!c.Armed)
                        return "not armed: already down";
                    return null;

                case Orbit:
                    // centre checked in CheckGoto; value = radius
                    if (c.Class == VehicleClass.Rover || c.Class == VehicleClass.Other)
                        return "orbit is for aircraft; use GO TO";
                    if (!c.Armed)
                        return "arm first";
                    if (!c.InAir)
                        return c.Class == VehicleClass.Copter ? "take off first" : "airborne vehicles only";
                    return Range(ref value, OrbitMinM, OrbitMaxM, "orbit radius", "m");

                case Goto:
                    // position checks in CheckGoto
                    if (!c.Armed)
                        return "arm first";
                    if (c.Class != VehicleClass.Rover && !c.InAir)
                        return c.Class == VehicleClass.Copter ? "take off first" : "airborne vehicles only";
                    if (c.Class == VehicleClass.Rover)
                        return null;
                    return Range(ref value, AltMinM, AltMaxM, "altitude", "m");
            }

            return "unknown action";
        }

        /// <summary>
        /// Parameters the web page may set as a one-click fix (engineer only, disarmed or not: they change no
        /// motion at once): terrain following in RTL. Name -> inclusive integer range.
        /// </summary>
        private static readonly Dictionary<string, int[]> FixParams = new Dictionary<string, int[]>
        {
            { "TERRAIN_ENABLE", new[] { 0, 1 } },
            { "TERRAIN_FOLLOW", new[] { 0, 4095 } },
            { "RTL_ALT_TYPE", new[] { 0, 1 } },
            { "RTL_AUTOLAND", new[] { 0, 3 } },   // plane: RTL ends on the mission's landing approach
            { "Q_RTL_MODE", new[] { 0, 3 } }      // QuadPlane: RTL ends in a vertical landing
        };

        /// <summary>Null when <paramref name="name"/> may be set to <paramref name="value"/> from the page; else why not.</summary>
        public static string CheckParam(string name, double value, bool engineer, bool connected)
        {
            if (!connected)
                return "vehicle not connected";
            if (!engineer)
                return "engineer only";
            int[] r;
            if (name == null || !FixParams.TryGetValue(name, out r))
                return "parameter '" + name + "' cannot be set from here";
            if (double.IsNaN(value) || value != Math.Floor(value) || value < r[0] || value > r[1])
                return name + " must be a whole number " + r[0] + " to " + r[1];
            return null;
        }

        /// <summary>Plane TERRAIN_FOLLOW: bit 0 all modes, bit 4 RTL.</summary>
        public static bool PlaneRtlFollowsTerrain(int terrainFollow)
        {
            return (terrainFollow & 1) != 0 || (terrainFollow & 16) != 0;
        }

        /// <summary>The go-to point: a real position within <see cref="GotoMaxKm"/> of the vehicle. Null when fine.</summary>
        public static string CheckGoto(double lat, double lon, double vehLat, double vehLon)
        {
            if (double.IsNaN(lat) || double.IsNaN(lon) || Math.Abs(lat) > 85 || Math.Abs(lon) > 180 || (lat == 0 && lon == 0))
                return "no target position";
            if (vehLat == 0 && vehLon == 0)
                return "vehicle has no position";
            var km = DistanceM(lat, lon, vehLat, vehLon) / 1000;
            if (km > GotoMaxKm)
                return "target is " + km.ToString("0", CultureInfo.InvariantCulture) + " km away (limit " + GotoMaxKm + " km)";
            return null;
        }

        public static double DistanceM(double lat1, double lon1, double lat2, double lon2)
        {
            const double R = 6371008.8;
            var p1 = lat1 * Math.PI / 180;
            var p2 = lat2 * Math.PI / 180;
            var dp = p2 - p1;
            var dl = (lon2 - lon1) * Math.PI / 180;
            var a = Math.Sin(dp / 2) * Math.Sin(dp / 2) + Math.Cos(p1) * Math.Cos(p2) * Math.Sin(dl / 2) * Math.Sin(dl / 2);
            return 2 * R * Math.Asin(Math.Min(1, Math.Sqrt(a)));
        }

        /// <summary>
        /// The parameter behind an in-flight setting, in the order to try (the first one the vehicle has wins).
        /// Orbit: Plane WP_LOITER_RAD (loiter, RTL loiter, mission loiters without a radius), Copter CIRCLE_RADIUS,
        /// Rover LOITER_RADIUS. Return altitude: Plane RTL_ALTITUDE (4.5+) or ALT_HOLD_RTL (cm), Copter RTL_ALT.
        /// </summary>
        public static string[] SettingParams(string act, VehicleClass c)
        {
            if (act == OrbitRadius)
            {
                switch (c)
                {
                    case VehicleClass.Plane: return new[] { "WP_LOITER_RAD" };
                    case VehicleClass.Copter: return new[] { "CIRCLE_RADIUS" };
                    case VehicleClass.Rover: return new[] { "LOITER_RADIUS" };
                }
            }

            if (act == RtlAlt)
            {
                switch (c)
                {
                    case VehicleClass.Plane: return new[] { "RTL_ALTITUDE", "ALT_HOLD_RTL" };
                    case VehicleClass.Copter: return new[] { "RTL_ALT" };
                }
            }

            return new string[0];
        }

        /// <summary>Metres to the parameter's own unit ("cm", "m", or empty meaning metres). Plane WP_LOITER_RAD keeps the sign (direction).</summary>
        public static double ToParamUnits(double metres, string units, string name)
        {
            var u = (units ?? "").Trim().ToLowerInvariant();
            var v = u == "cm" || u == "centimeters" || u == "centimeter" ? metres * 100 : metres;
            if (name == "ALT_HOLD_RTL" && u.Length == 0)
                v = metres * 100;   // documented in cm when metadata is missing
            return Math.Round(v);
        }

        /// <summary>
        /// Copter orbit entry: Copter's CIRCLE centres on the point CIRCLE_RADIUS ahead of the nose, so the vehicle
        /// goes to the edge of the wanted circle on its own side, turns to face the centre, then enters CIRCLE.
        /// Returns the edge point (on the line centre → vehicle) and the yaw that faces the centre.
        /// </summary>
        public static void CopterOrbitEntry(double cLat, double cLon, double vLat, double vLon, double radiusM,
            out double eLat, out double eLon, out double yawDeg)
        {
            var brgToVeh = BearingDeg(cLat, cLon, vLat, vLon);
            if (DistanceM(cLat, cLon, vLat, vLon) < 1)
                brgToVeh = 180;
            SimPlan.Offset(cLat, cLon, brgToVeh, radiusM, out eLat, out eLon);
            yawDeg = (brgToVeh + 180) % 360;
        }

        public static double BearingDeg(double lat1, double lon1, double lat2, double lon2)
        {
            var p1 = lat1 * Math.PI / 180;
            var p2 = lat2 * Math.PI / 180;
            var dl = (lon2 - lon1) * Math.PI / 180;
            var y = Math.Sin(dl) * Math.Cos(p2);
            var x = Math.Cos(p1) * Math.Sin(p2) - Math.Sin(p1) * Math.Cos(p2) * Math.Cos(dl);
            return (Math.Atan2(y, x) * 180 / Math.PI + 360) % 360;
        }

        /// <summary>DO_CHANGE_SPEED speed type: airspeed for planes, ground speed otherwise.</summary>
        public static float SpeedType(VehicleClass c)
        {
            return c == VehicleClass.Plane ? 0f : 1f;
        }

        public static string Describe(string act, double value)
        {
            var inv = CultureInfo.InvariantCulture;
            switch (act)
            {
                case Arm: return "ARM";
                case Disarm: return "DISARM";
                case Takeoff: return "TAKEOFF to " + value.ToString("0", inv) + " m";
                case MissionStart: return "START MISSION";
                case SetWp: return "SET WP " + value.ToString("0", inv);
                case Speed: return "SPEED " + value.ToString("0.#", inv) + " m/s";
                case Alt: return "ALT " + value.ToString("0", inv) + " m";
                case Reboot: return "REBOOT AUTOPILOT";
                case CalBaro: return "CALIBRATE BARO";
                case OrbitRadius: return "ORBIT RADIUS " + value.ToString("0", inv) + " m";
                case RtlAlt: return "RETURN ALT " + value.ToString("0", inv) + " m";
                case GimbalLock: return "GIMBAL LOCK";
                case GimbalFollow: return "GIMBAL FOLLOW";
                case Goto: return "GO TO (GUIDED)";
                case Roi: return "POINT CAMERA";
                case RoiNone: return "CAMERA FREE";
                case Orbit: return "ORBIT POINT r " + value.ToString("0", inv) + " m";
                case Land: return "LAND";
                case LandAt: return "LAND AT POINT";
            }

            return act;
        }

        private static string Range(ref double v, double min, double max, string what, string unit)
        {
            if (double.IsNaN(v) || double.IsInfinity(v) || v < min || v > max)
                return what + " must be " + min.ToString(CultureInfo.InvariantCulture) + " to " +
                       max.ToString(CultureInfo.InvariantCulture) + " " + unit;
            return null;
        }
    }
}
