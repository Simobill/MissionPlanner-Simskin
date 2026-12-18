using System;
using System.Collections.Generic;
using System.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>One mission item as the vehicle stores it: what an in-flight edit compares. Index 0 is home.</summary>
    public sealed class MissionItemKey
    {
        public int Cmd, Frame;
        public double Lat, Lon, Alt, P1, P2, P3, P4;

        /// <summary>
        /// The same item as far as the vehicle is concerned: positions within 1e-7° (the MISSION_ITEM_INT step), altitude within
        /// 1 cm, parameters within 1e-3 (they travel as float).
        /// </summary>
        public bool Same(MissionItemKey o)
        {
            if (o == null)
                return false;
            return Cmd == o.Cmd && Frame == o.Frame && Near(Lat, o.Lat, 1.5e-7) && Near(Lon, o.Lon, 1.5e-7) && Near(Alt, o.Alt, 0.01) &&
                   Near(P1, o.P1, 1e-3) && Near(P2, o.P2, 1e-3) && Near(P3, o.P3, 1e-3) && Near(P4, o.P4, 1e-3);
        }

        private static bool Near(double a, double b, double tol)
        {
            if (double.IsNaN(a) || double.IsNaN(b))
                return double.IsNaN(a) && double.IsNaN(b);
            return Math.Abs(a - b) <= tol * Math.Max(1, Math.Max(Math.Abs(a), Math.Abs(b)) / 1e3);
        }

        /// <summary>
        /// The check after a write: the same command, and for an item with a position the same place and height. The autopilot may
        /// store parameters it does not use as 0, so they are not compared here.
        /// </summary>
        public bool SameWhere(MissionItemKey o)
        {
            if (o == null || Cmd != o.Cmd)
                return false;
            if (Math.Abs(Lat) < 1e-9 && Math.Abs(Lon) < 1e-9)
                return true;
            return Near(Lat, o.Lat, 1.5e-7) && Near(Lon, o.Lon, 1.5e-7) && Math.Abs(Alt - o.Alt) <= 0.1;
        }

        public override string ToString()
        {
            return Cmd + "@" + Lat.ToString("F7") + "," + Lon.ToString("F7") + "," + Alt.ToString("F2");
        }
    }

    public enum MissionEditMethod
    {
        /// <summary>Nothing differs from what the vehicle holds.</summary>
        None,

        /// <summary>Same item count: only the changed items are sent (MISSION_WRITE_PARTIAL_LIST), the vehicle keeps flying AUTO.</summary>
        Partial,

        /// <summary>
        /// The item count changes (an insert or a delete renumbers everything after it): the vehicle is held at its position, the whole
        /// mission is written and read back, the current item is set, then AUTO resumes.
        /// </summary>
        HoldAndRewrite,

        /// <summary>Not flying a mission: an ordinary full write.</summary>
        Full
    }

    public sealed class MissionEditPlan
    {
        public MissionEditMethod Method;

        /// <summary>Partial: inclusive index ranges to send, in order. Never includes index 0 (home).</summary>
        public List<int[]> Ranges = new List<int[]>();

        public int ItemsSent;

        /// <summary>The item the vehicle should fly to after the edit (the index in the new mission).</summary>
        public int NewCurrent;

        /// <summary>The current item itself changed, or moved: the vehicle must be told again which item to fly to.</summary>
        public bool ResendCurrent;

        public int FirstChange = -1;
        public string Why = "";
    }

    /// <summary>
    /// In-flight mission edits (18 Dec). A full write while a vehicle flies AUTO replaces items under it, item by item, for the whole
    /// transfer. Instead: the same item count → only the changed items go up and the vehicle carries on; a different count → the vehicle
    /// holds where it is while the mission is rewritten, verified and resumed at the matching item. Pure: the host does the transfer.
    /// ArduPilot facts this relies on (master, Dec 2026): a partial write replaces items in place and keeps the mission running; Copter
    /// and Rover restart the active leg when its item changes, Plane does not (so the current item is set again); MISSION_COUNT
    /// truncates even while armed, while MISSION_CLEAR_ALL is refused while a mission runs.
    /// </summary>
    public static class MissionEdit
    {
        /// <summary>Changed items this close together are sent as one range: one partial-list request instead of two.</summary>
        public const int MergeGap = 2;

        /// <summary>Whether a write to this vehicle counts as an in-flight edit: armed and flying a mission.</summary>
        public static bool InFlightAuto(bool armed, string mode)
        {
            return armed && string.Equals((mode ?? "").Trim(), "AUTO", StringComparison.OrdinalIgnoreCase);
        }

        /// <param name="onVehicle">The mission the vehicle holds, home at 0.</param>
        /// <param name="draft">The new mission, home at 0.</param>
        /// <param name="current">The item the vehicle is flying to now (MISSION_CURRENT).</param>
        /// <param name="inFlightAuto">From <see cref="InFlightAuto"/>.</param>
        public static MissionEditPlan Plan(IList<MissionItemKey> onVehicle, IList<MissionItemKey> draft, int current, bool inFlightAuto)
        {
            var p = new MissionEditPlan { NewCurrent = current };
            if (draft == null || draft.Count < 2)
            {
                p.Method = MissionEditMethod.Full;
                p.Why = "the new mission has no items";
                return p;
            }

            if (!inFlightAuto || onVehicle == null || onVehicle.Count < 1)
            {
                p.Method = MissionEditMethod.Full;
                p.ItemsSent = draft.Count;
                p.Why = !inFlightAuto ? "not flying a mission" : "the vehicle's mission is not known";
                return p;
            }

            int n = Math.Min(onVehicle.Count, draft.Count), first = -1;
            for (int i = 1; i < n; i++)
                if (!onVehicle[i].Same(draft[i]))
                {
                    first = i;
                    break;
                }

            if (first < 0 && onVehicle.Count != draft.Count)
                first = n;
            p.FirstChange = first;

            if (onVehicle.Count == draft.Count)
            {
                var changed = new List<int>();
                for (int i = 1; i < draft.Count; i++)
                    if (!onVehicle[i].Same(draft[i]))
                        changed.Add(i);
                if (changed.Count == 0)
                {
                    p.Method = MissionEditMethod.None;
                    p.Why = "the vehicle already holds this mission";
                    return p;
                }

                p.Method = MissionEditMethod.Partial;
                p.Ranges = Ranges(changed, MergeGap);
                p.ItemsSent = p.Ranges.Sum(r => r[1] - r[0] + 1);
                p.NewCurrent = current;
                p.ResendCurrent = changed.Contains(current);
                p.Why = changed.Count + " item" + (changed.Count == 1 ? "" : "s") + " changed, the count is the same";
                return p;
            }

            p.Method = MissionEditMethod.HoldAndRewrite;
            p.ItemsSent = draft.Count;
            p.NewCurrent = MapCurrent(onVehicle, draft, current, first);
            p.ResendCurrent = true;
            p.Why = (draft.Count > onVehicle.Count ? "items inserted" : "items deleted") + " from item " + first + ": everything after it is renumbered";
            return p;
        }

        /// <summary>Sorted indexes to inclusive ranges, joining ranges separated by at most <paramref name="gap"/> unchanged items.</summary>
        public static List<int[]> Ranges(IList<int> sorted, int gap)
        {
            var r = new List<int[]>();
            foreach (var i in sorted.OrderBy(x => x))
            {
                if (r.Count > 0 && i - r[r.Count - 1][1] <= gap + 1)
                    r[r.Count - 1][1] = i;
                else
                    r.Add(new[] { i, i });
            }

            return r;
        }

        /// <summary>
        /// Where the vehicle carries on in the renumbered mission:
        /// - a change after the item it is flying to: it keeps that item;
        /// - a change at that item (an item inserted in front of it, or the item itself edited or deleted): it flies to what now
        ///   stands there, so a newly inserted point is not skipped;
        /// - a change behind it (already flown): it keeps flying to the same item, found again in the renumbered mission; if that item
        ///   is gone, to the item that followed it.
        /// Never home (0), never past the end.
        /// </summary>
        public static int MapCurrent(IList<MissionItemKey> onVehicle, IList<MissionItemKey> draft, int current, int firstChange)
        {
            int last = draft.Count - 1;
            if (last < 1 || current < 1)
                return 1;
            if (firstChange < 0 || current < firstChange)
                return Math.Min(current, last);
            if (current == firstChange)
                return Math.Min(current, last);

            // behind it: look the same item up again, then the ones that followed it
            for (int k = current; k < onVehicle.Count && k <= current + 3; k++)
            {
                int best = Find(draft, onVehicle[k], current, firstChange);
                if (best > 0)
                    return best;
            }

            return Math.Max(1, Math.Min(firstChange, last));
        }

        private static int Find(IList<MissionItemKey> draft, MissionItemKey item, int near, int from)
        {
            int best = -1;
            for (int i = Math.Max(1, from); i < draft.Count; i++)
                if (draft[i].Same(item) && (best < 0 || Math.Abs(i - near) < Math.Abs(best - near)))
                    best = i;
            return best;
        }

        /// <summary>Indexes whose read-back item is not what was written (command, place, height); empty when all match.</summary>
        public static List<int> Mismatches(IDictionary<int, MissionItemKey> readBack, IList<MissionItemKey> draft)
        {
            var bad = new List<int>();
            foreach (var kv in readBack.OrderBy(k => k.Key))
                if (kv.Key < 1 || kv.Key >= draft.Count || !draft[kv.Key].SameWhere(kv.Value))
                    bad.Add(kv.Key);
            return bad;
        }
    }
}
