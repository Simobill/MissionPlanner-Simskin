using System;
using System.Collections.Generic;
using System.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>How a vehicle was put on hold, which decides how RESUME undoes it.</summary>
    public enum HoldHow
    {
        /// <summary>MAV_CMD_DO_PAUSE_CONTINUE accepted: still in AUTO/GUIDED, resumed with continue.</summary>
        PauseCommand,

        /// <summary>Pause refused: switched to the class's hold mode; resumed by going back to the previous mode.</summary>
        HoldMode,

        /// <summary>GUIDED pause refused: re-targeted at its present position; resumed by re-sending the GO TO target.</summary>
        GuidedHere
    }

    /// <summary>
    /// PAUSE / RESUME (HOLD) rules, and the mode LOITER uses. Pure: which vehicles can be paused, and which mode holds a vehicle at its
    /// present position when the autopilot refuses DO_PAUSE_CONTINUE (Copter 4.2+ accepts it in AUTO and GUIDED;
    /// other firmware may not).
    /// </summary>
    public static class HoldLogic
    {
        /// <summary>Only a vehicle flying a mission (AUTO) or a GO TO (GUIDED) is paused; any other mode is left alone.</summary>
        public static bool CanPause(string mode, bool armed)
        {
            var m = (mode ?? "").Trim().ToUpperInvariant();
            return armed && (m == "AUTO" || m == "GUIDED");
        }

        /// <summary>
        /// The mode that holds the vehicle where it is now. Plane LOITER circles the entry point at the present
        /// altitude (QLOITER when hovering in a Q mode: LOITER would start a transition). Copter BRAKE holds position
        /// and altitude and ignores the sticks (LOITER would follow an off-centre stick). Rover HOLD stops; a boat
        /// (MAV_TYPE 11) drifts in HOLD, so it gets LOITER. Null when the vehicle offers none of them.
        /// </summary>
        public static string HoldMode(VehicleClass cls, string currentMode, int mavType, IEnumerable<string> available)
        {
            var av = new HashSet<string>((available ?? Enumerable.Empty<string>()).Select(a => (a ?? "").ToUpperInvariant()));
            var cur = (currentMode ?? "").ToUpperInvariant();
            string[] order;
            switch (cls)
            {
                case VehicleClass.Plane:
                    order = cur.StartsWith("Q") ? new[] { "QLOITER", "QHOVER", "LOITER" } : new[] { "LOITER" };
                    break;
                case VehicleClass.Copter:
                    order = new[] { "BRAKE", "LOITER", "POSHOLD" };
                    break;
                case VehicleClass.Rover:
                    order = mavType == 11 ? new[] { "LOITER", "HOLD" } : new[] { "HOLD", "LOITER" };
                    break;
                default:
                    order = new[] { "LOITER", "HOLD", "BRAKE" };
                    break;
            }

            return order.FirstOrDefault(av.Contains);
        }

        /// <summary>
        /// Whether a recorded hold still stands, given the vehicle's mode now: someone changing mode (RC, another
        /// GCS, a failsafe) ends it. heldMode is the mode the vehicle was left in (AUTO/GUIDED, or the hold mode).
        /// </summary>
        public static bool StillHeld(string heldMode, string modeNow, bool armed)
        {
            return armed && string.Equals((heldMode ?? "").Trim(), (modeNow ?? "").Trim(), StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// Hold timeout: null while fine, else the reason to ask for (or do) a return. Minutes 0 = no time limit;
        /// battery percent below 0 = not reported.
        /// </summary>
        public static string Expired(double heldMinutes, double timeoutMinutes, int battPct, int battLimitPct)
        {
            if (battPct >= 0 && battLimitPct > 0 && battPct <= battLimitPct)
                return "battery " + battPct + "% on hold (limit " + battLimitPct + "%)";
            if (timeoutMinutes > 0 && heldMinutes >= timeoutMinutes)
                return "on hold " + Math.Floor(heldMinutes) + " min (limit " + timeoutMinutes + " min)";
            return null;
        }
    }
}
