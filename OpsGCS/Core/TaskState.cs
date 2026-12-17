using System;
using System.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    public enum TaskStateKind
    {
        Unknown,
        Safe,       // disarmed
        Ready,      // armed on the ground
        Executing,  // flying the mission
        Paused,     // mission paused (pause command), still in AUTO
        Complete,   // mission finished
        Holding,    // hold / loiter / brake at a position
        GoingTo,    // GUIDED to a point
        Orbiting,   // circling a point
        Returning,  // RTL family
        Landing,    // LAND family
        Manual      // airborne in a pilot mode
    }

    /// <summary>Which column of the state map a state sits in; the page colours by it.</summary>
    public enum TaskGroup
    {
        Ground,
        Mission,
        OffMission,
        Recovery
    }

    /// <summary>What the vehicle is doing, in operational words, worked out from telemetry. Pure.</summary>
    public class TaskState
    {
        public TaskStateKind Kind;
        public TaskGroup Group;

        /// <summary>Short chip text: EXECUTING WP 3/9, PAUSED at WP 3, GOING TO, ...</summary>
        public string Text;

        /// <summary>Where it came from, for the hover box: "MISSION_CURRENT", "mode RTL", "pause sent from here".</summary>
        public string Basis;

        // MAVLink MISSION_STATE
        public const int MsUnknown = 0, MsNoMission = 1, MsNotStarted = 2, MsActive = 3, MsPaused = 4, MsComplete = 5;

        private static readonly string[] RtlModes = { "RTL", "QRTL", "SMART_RTL", "SMARTRTL", "AUTO_RTL", "AUTORTL" };
        private static readonly string[] LandModes = { "LAND", "QLAND" };
        private static readonly string[] HoldModes = { "LOITER", "BRAKE", "HOLD", "QLOITER", "QHOVER", "POSHOLD" };
        private static readonly string[] OrbitModes = { "CIRCLE" };

        /// <param name="mode">Flight mode name as Mission Planner reports it.</param>
        /// <param name="airborne">Flying (or moving, for a rover): armed and off the ground.</param>
        /// <param name="missionState">MISSION_CURRENT.mission_state (ArduPilot 4.4+), or -1 when the vehicle does not send it.</param>
        /// <param name="currentWp">Current mission item (1 = first after home).</param>
        /// <param name="missionCount">Mission items including home (0 or 1 = no mission).</param>
        /// <param name="pausedHere">A pause sent from this GCS that still stands (HoldLogic).</param>
        /// <param name="lastVerb">The last verb sent from here that still applies ("orbit", "goto"), or null.</param>
        public static TaskState Of(string mode, bool armed, bool airborne, int missionState, int currentWp, int missionCount, bool pausedHere, string lastVerb)
        {
            var m = (mode ?? "").Trim().ToUpperInvariant();
            var items = Math.Max(0, missionCount - 1);
            var wp = items > 0 ? Math.Max(1, Math.Min(items, currentWp)) : 0;
            var src = missionState > 0 ? "mission state from the vehicle" : "mode " + (m.Length > 0 ? m : "?");

            if (RtlModes.Contains(m))
                return Make(TaskStateKind.Returning, "RETURNING", "mode " + m);
            if (LandModes.Contains(m))
                return Make(TaskStateKind.Landing, "LANDING", "mode " + m);

            if (!armed)
                return Make(TaskStateKind.Safe, missionState == MsComplete ? "SAFE · mission complete" : "SAFE", "disarmed");

            if (m == "AUTO")
            {
                if (missionState == MsComplete)
                    return Make(TaskStateKind.Complete, "COMPLETE", src);
                if (missionState == MsPaused || pausedHere)
                    return Make(TaskStateKind.Paused, items > 0 ? "PAUSED at WP " + wp : "PAUSED", missionState == MsPaused ? src : "pause sent from this GCS");
                if (!airborne)
                    return Make(TaskStateKind.Ready, items > 0 ? "READY · " + items + " items" : "READY · no mission", "armed on the ground, AUTO");
                return Make(TaskStateKind.Executing, items > 0 ? "EXECUTING WP " + wp + "/" + items : "EXECUTING", src);
            }

            if (!airborne)
                return Make(TaskStateKind.Ready, items > 0 ? "READY · " + items + " items" : "READY · no mission", "armed on the ground");

            if (m == "GUIDED")
            {
                if (pausedHere)
                    return Make(TaskStateKind.Holding, "HOLDING", "GO TO paused from this GCS");
                if (string.Equals(lastVerb, "orbit", StringComparison.OrdinalIgnoreCase))
                    return Make(TaskStateKind.Orbiting, "ORBITING", "orbit sent from this GCS");
                return Make(TaskStateKind.GoingTo, "GOING TO", "mode GUIDED");
            }

            if (OrbitModes.Contains(m))
                return Make(TaskStateKind.Orbiting, "ORBITING", "mode " + m);
            if (HoldModes.Contains(m))
                return Make(TaskStateKind.Holding, "HOLDING", "mode " + m);

            return Make(TaskStateKind.Manual, "MANUAL · " + (m.Length > 0 ? m : "?"), "pilot mode " + m);
        }

        public static TaskGroup GroupOf(TaskStateKind k)
        {
            switch (k)
            {
                case TaskStateKind.Executing:
                case TaskStateKind.Paused:
                case TaskStateKind.Complete:
                    return TaskGroup.Mission;
                case TaskStateKind.Holding:
                case TaskStateKind.GoingTo:
                case TaskStateKind.Orbiting:
                    return TaskGroup.OffMission;
                case TaskStateKind.Returning:
                case TaskStateKind.Landing:
                    return TaskGroup.Recovery;
                default:
                    return TaskGroup.Ground;
            }
        }

        private static TaskState Make(TaskStateKind k, string text, string basis)
        {
            return new TaskState { Kind = k, Group = GroupOf(k), Text = text, Basis = basis };
        }

        /// <summary>The states that show a command took effect.</summary>
        public static TaskStateKind[] Expected(string verb)
        {
            switch ((verb ?? "").ToLowerInvariant())
            {
                case "start":
                case "mission":
                case "resume":
                case "continue":
                case "restart":
                    return new[] { TaskStateKind.Executing };
                case "pause":
                case "hold":
                    return new[] { TaskStateKind.Paused, TaskStateKind.Holding };
                case "loiter":
                    return new[] { TaskStateKind.Holding };
                case "goto":
                    return new[] { TaskStateKind.GoingTo };
                case "orbit":
                case "circle":
                    return new[] { TaskStateKind.Orbiting };
                case "return":
                    return new[] { TaskStateKind.Returning };
                case "land":
                    return new[] { TaskStateKind.Landing };
                default:
                    return new TaskStateKind[0];
            }
        }
    }

    /// <summary>
    /// One command's progress: sent → accepted (the autopilot acknowledged it) → in effect (telemetry shows the
    /// expected state). Pure: the host calls Accept / Reject and Observe with each new state.
    /// </summary>
    public class CommandTrack
    {
        public string Verb, Label;
        public DateTime SentUtc;
        public bool? Accepted;  // null = no answer yet
        public bool InEffect;
        public string Why;
        public TaskStateKind[] Expect = new TaskStateKind[0];

        public const double EffectTimeoutSec = 15;

        public static CommandTrack Sent(string verb, string label, DateTime now)
        {
            return new CommandTrack { Verb = verb, Label = label, SentUtc = now, Expect = TaskState.Expected(verb) };
        }

        public void Observe(TaskStateKind now)
        {
            if (Accepted == false || InEffect)
                return;
            if (Expect.Length > 0 && Expect.Contains(now))
            {
                InEffect = true;
                if (Accepted == null)
                    Accepted = true; // the state changed, so it was taken whether or not an ACK came back
            }
        }

        /// <summary>sent | accepted | effect | failed | late (no expected state within EffectTimeoutSec).</summary>
        public string Stage(DateTime now)
        {
            if (Accepted == false)
                return "failed";
            if (InEffect)
                return "effect";
            if (Expect.Length == 0) // nothing in the task state shows it (altitude, speed, camera): the ACK is the end
                return Accepted == true ? "accepted" : (now - SentUtc).TotalSeconds > EffectTimeoutSec ? "late" : "sent";
            if ((now - SentUtc).TotalSeconds > EffectTimeoutSec)
                return "late";
            return Accepted == true ? "accepted" : "sent";
        }
    }
}
