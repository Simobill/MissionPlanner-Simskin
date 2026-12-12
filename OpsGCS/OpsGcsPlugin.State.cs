using System;
using System.Collections.Concurrent;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.UI;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Phase 1 of the mission tools revamp: the task state of every vehicle (what it is doing, in operational words)
    /// and the progress of the last command sent to it: sent → accepted → in effect.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private readonly ConcurrentDictionary<string, CommandTrack> _cmds = new ConcurrentDictionary<string, CommandTrack>();
        private readonly ConcurrentDictionary<string, string> _lastVerb = new ConcurrentDictionary<string, string>();

        /// <summary>A command left this GCS. accepted: null when no answer is known yet.</summary>
        private void Track(string key, string verb, string label, bool? accepted, string why = null, TaskStateKind[] expect = null)
        {
            if (string.IsNullOrEmpty(key))
                return;
            var t = CommandTrack.Sent(verb, label, DateTime.UtcNow);
            if (expect != null && expect.Length > 0)
                t.Expect = expect;
            t.Accepted = accepted;
            t.Why = why;
            _cmds[key] = t;
            if (accepted != false && (verb == "goto" || verb == "orbit"))
                _lastVerb[key] = verb;
        }

        /// <summary>The verb a flight mode request stands for, for the expected state.</summary>
        private static string VerbOfMode(string mode)
        {
            var m = (mode ?? "").ToUpperInvariant();
            if (m == "AUTO") return "mission";
            if (m == "RTL" || m == "QRTL" || m == "SMART_RTL") return "return";
            if (m == "LAND" || m == "QLAND") return "land";
            if (m == "CIRCLE") return "circle";
            if (m == "LOITER" || m == "BRAKE" || m == "HOLD" || m == "QLOITER") return "hold";
            return "mode";
        }

        private static string VerbOfAction(string act)
        {
            switch (act)
            {
                case "missionStart": return "start";
                case "goto": return "goto";
                case "orbit": return "orbit";
                case "pause": return "pause";
                case "resume": return "resume";
                default: return act ?? "action";
            }
        }

        private static int MissionStateOf(FleetRow r)
        {
            try
            {
                var msg = r.Mav.getPacketLast((uint)MAVLink.MAVLINK_MSG_ID.MISSION_CURRENT);
                if (msg == null)
                    return -1;
                var mc = msg.ToStructure<MAVLink.mavlink_mission_current_t>();
                return mc.mission_state > 0 ? mc.mission_state : -1; // 0: not filled (older firmware, MAVLink 1)
            }
            catch
            {
                return -1;
            }
        }

        /// <summary>Called with every state post: adds "task" and "cmd" to the vehicle's JSON.</summary>
        private void StateTick(FleetRow r, JObject vj)
        {
            var key = r.Mav.sysid + ":" + r.Mav.compid;
            var s = r.Snapshot;
            if (s == null || !s.Connected)
            {
                vj["task"] = new JObject { ["kind"] = "Unknown", ["group"] = "Ground", ["text"] = "NO LINK", ["basis"] = "no telemetry" };
                return;
            }

            var mode = (s.Mode ?? "").ToUpperInvariant();
            string verb;
            if (mode != "GUIDED" && _lastVerb.TryGetValue(key, out verb))
                _lastVerb.TryRemove(key, out verb); // GO TO / ORBIT ended
            _lastVerb.TryGetValue(key, out verb);

            var airborne = s.Armed && (s.AltM > 2 || s.GroundSpeedMs > 1.5);
            var ts = TaskState.Of(s.Mode, s.Armed, airborne, MissionStateOf(r), s.CurrentWp, s.MissionCount, _holds.ContainsKey(key), verb);
            vj["task"] = new JObject { ["kind"] = ts.Kind.ToString(), ["group"] = ts.Group.ToString(), ["text"] = ts.Text, ["basis"] = ts.Basis };
            AddVerbs(r, vj, ts, airborne);
            MultiTick(r, vj);

            CommandTrack c;
            if (_cmds.TryGetValue(key, out c))
            {
                c.Observe(ts.Kind);
                var now = DateTime.UtcNow;
                var age = (now - c.SentUtc).TotalSeconds;
                var stage = c.Stage(now);
                // a settled command stays on the card for a short while; a failed or late one for longer
                if (age > (stage == "effect" || stage == "accepted" ? 20 : 90))
                    _cmds.TryRemove(key, out c);
                else
                    vj["cmd"] = new JObject { ["label"] = c.Label, ["stage"] = stage, ["why"] = c.Why, ["age"] = Math.Round(age) };
            }
        }
    }
}
