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

        public static readonly string[] All = { Arm, Disarm, Takeoff, MissionStart, SetWp, Speed, Alt, Reboot, CalBaro };

        private static readonly HashSet<string> EngineerOnly = new HashSet<string> { Reboot, CalBaro };

        public const double TakeoffMinM = 2, TakeoffMaxM = 300;
        public const double SpeedMinMs = 1, SpeedMaxMs = 60;
        public const double AltMinM = 5, AltMaxM = 3000;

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
            { "RTL_ALT_TYPE", new[] { 0, 1 } }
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
