using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// Sorts ArduPilot parameters into subsystems for the PARAMETERS screen, by name prefix (longest prefix wins),
    /// and checks a new value against the parameter's documented range and options. Pure.
    /// </summary>
    public static class ParamGroups
    {
        // prefix → group; order does not matter, the longest matching prefix wins
        private static readonly KeyValuePair<string, string>[] Prefixes = new Dictionary<string, string>
        {
            { "ARMING_", "Arming and failsafe" }, { "FS_", "Arming and failsafe" }, { "BATT", "Battery and power" }, { "THR_FS", "Arming and failsafe" },
            { "AFS_", "Arming and failsafe" }, { "FENCE_", "Fence and rally" }, { "RALLY_", "Fence and rally" },
            { "GPS", "GPS and navigation" }, { "AHRS_", "Attitude and EKF" }, { "EK2_", "Attitude and EKF" }, { "EK3_", "Attitude and EKF" },
            { "INS_", "Sensors" }, { "COMPASS_", "Sensors" }, { "ARSPD", "Sensors" }, { "BARO", "Sensors" }, { "RNGFND", "Sensors" },
            { "FLOW_", "Sensors" }, { "VISO_", "Sensors" }, { "TERRAIN_", "GPS and navigation" },
            { "WP_", "Navigation and mission" }, { "WPNAV_", "Navigation and mission" }, { "NAVL1_", "Navigation and mission" },
            { "MIS_", "Navigation and mission" }, { "RTL_", "Navigation and mission" }, { "LOIT_", "Navigation and mission" },
            { "CIRCLE_", "Navigation and mission" }, { "LAND_", "Navigation and mission" }, { "TKOFF_", "Navigation and mission" },
            { "ALT_", "Navigation and mission" }, { "GUID_", "Navigation and mission" }, { "AUTO_", "Navigation and mission" },
            { "TECS_", "Fixed-wing control" }, { "RLL", "Fixed-wing control" }, { "PTCH", "Fixed-wing control" }, { "YAW2SRV", "Fixed-wing control" },
            { "AIRSPEED_", "Fixed-wing control" }, { "TRIM_", "Fixed-wing control" }, { "ROLL_LIMIT", "Fixed-wing control" },
            { "PTCH_LIM", "Fixed-wing control" }, { "STALL_", "Fixed-wing control" }, { "STAB_", "Fixed-wing control" },
            { "Q_", "VTOL (QuadPlane)" },
            { "ATC_", "Multirotor control" }, { "PSC_", "Multirotor control" }, { "PILOT_", "Multirotor control" }, { "ANGLE_MAX", "Multirotor control" },
            { "ACRO_", "Multirotor control" }, { "MOT_", "Motors" }, { "H_", "Motors" }, { "ESC_", "Motors" },
            { "SERVO", "Servos and outputs" }, { "RELAY", "Servos and outputs" }, { "OUT", "Servos and outputs" },
            { "RC", "Radio control" }, { "RCMAP_", "Radio control" }, { "FLTMODE", "Flight modes" }, { "MODE", "Flight modes" },
            { "INITIAL_MODE", "Flight modes" },
            { "SERIAL", "Serial ports and telemetry" }, { "SR", "Serial ports and telemetry" }, { "MAV_", "Serial ports and telemetry" },
            { "TELEM_", "Serial ports and telemetry" }, { "SYSID_", "Serial ports and telemetry" }, { "CAN_", "CAN and peripherals" },
            { "MNT", "Camera and gimbal" }, { "CAM", "Camera and gimbal" },
            { "LOG_", "Logging" }, { "SCR_", "Scripting" }, { "SIM_", "Simulator" }, { "BRD_", "Board" }, { "NTF_", "Board" },
            { "SCHED_", "Board" }, { "STAT_", "Board" }, { "FORMAT_VERSION", "Board" }, { "ADSB_", "ADS-B and avoidance" },
            { "AVD_", "ADS-B and avoidance" }, { "OA_", "ADS-B and avoidance" }, { "AVOID_", "ADS-B and avoidance" },
            { "CRUISE_", "Rover control" }, { "ATC_STR", "Rover control" }, { "TURN_", "Rover control" }, { "WP_SPEED", "Navigation and mission" },
            { "WNDVN_", "Rover control" }, { "SAIL_", "Rover control" }, { "PRX", "ADS-B and avoidance" }, { "SPRAY_", "Payload" },
            { "GRIP_", "Payload" }, { "WINCH_", "Payload" }, { "EFI_", "Motors" }, { "ICE_", "Motors" }, { "GEN_", "Battery and power" },
            { "TERMINATION", "Arming and failsafe" }, { "FLAP", "Fixed-wing control" }, { "KFF_", "Fixed-wing control" },
            { "MIXING_", "Fixed-wing control" }, { "THR_", "Throttle" }, { "THROTTLE", "Throttle" }, { "NAVL1", "Navigation and mission" },
            { "GCS_PID", "Board" }, { "DID_", "Remote ID" }, { "RPM", "Sensors" }, { "EAHRS_", "Attitude and EKF" }
        }.OrderByDescending(kv => kv.Key.Length).ToArray();

        public const string Other = "Other";

        public static string Of(string name)
        {
            if (string.IsNullOrEmpty(name))
                return Other;
            foreach (var kv in Prefixes)
            {
                if (name.StartsWith(kv.Key, StringComparison.Ordinal))
                {
                    // "RC" must not catch RCMAP_ (longer prefix wins) or RC_ plus digits only: both are radio control anyway
                    return kv.Value;
                }
            }

            return Other;
        }

        /// <summary>
        /// Null when <paramref name="value"/> fits the documented range ("min max") and option list ("0:Off,1:On"),
        /// else the reason. Missing metadata accepts any number.
        /// </summary>
        public static string Check(double value, string range, string options)
        {
            if (double.IsNaN(value) || double.IsInfinity(value))
                return "not a number";
            if (!string.IsNullOrWhiteSpace(range))
            {
                var p = range.Trim().Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                double lo, hi;
                if (p.Length == 2 && double.TryParse(p[0], NumberStyles.Float, CultureInfo.InvariantCulture, out lo) &&
                    double.TryParse(p[1], NumberStyles.Float, CultureInfo.InvariantCulture, out hi) && (value < lo || value > hi))
                    return "outside the documented range " + p[0] + " to " + p[1];
            }

            if (!string.IsNullOrWhiteSpace(options))
            {
                var vals = new List<double>();
                foreach (var o in options.Split(','))
                {
                    var c = o.IndexOf(':');
                    double d;
                    if (c > 0 && double.TryParse(o.Substring(0, c).Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out d))
                        vals.Add(d);
                }

                if (vals.Count > 0 && !vals.Any(d => Math.Abs(d - value) < 1e-6))
                    return "not one of the documented options";
            }

            return null;
        }
    }
}
