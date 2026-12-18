using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using MissionPlanner.ArduPilot;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.OpsGCS.WebUI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// In-flight mission edits (18 Dec, `Core/MissionEdit`). A write to a vehicle that is armed and flying AUTO does not replace the
    /// whole mission under it: the same item count sends only the changed items (our own partial write, read back); a different count
    /// holds the vehicle where it is, rewrites and verifies the mission, sets the item to fly to and resumes AUTO. The page asks first
    /// (`planDiff`) so the write confirm says which of the two will happen.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private static MissionItemKey KeyOf(Locationwp w)
        {
            return new MissionItemKey { Cmd = w.id, Frame = w.frame, Lat = w.lat, Lon = w.lng, Alt = w.alt, P1 = w.p1, P2 = w.p2, P3 = w.p3, P4 = w.p4 };
        }

        /// <summary>What this GCS last read from or wrote to the vehicle, when it covers every item of a mission of this count.</summary>
        private static List<Locationwp> CachedMission(FleetRow row, int count)
        {
            var wps = row.Mav.wps.ToArray().ToDictionary(kv => kv.Key, kv => kv.Value);
            if (count < 1)
                return null;
            var list = new List<Locationwp>();
            for (int i = 0; i < count; i++)
            {
                MAVLink.mavlink_mission_item_int_t it;
                if (!wps.TryGetValue(i, out it))
                    return null;
                list.Add((Locationwp)it);
            }

            return list;
        }

        /// <summary>Page asks how a write to this vehicle would go: answered with the method, the items sent and where it carries on.</summary>
        private void PlanDiff(JObject m)
        {
            var key = (string)m["key"];
            var row = FindRow(key);
            var reply = new JObject { ["type"] = "planDiff", ["key"] = key, ["id"] = m["id"] };
            try
            {
                if (row == null || row.Snapshot == null)
                    throw new ArgumentException("vehicle " + key + " is not connected");
                var list = PlanCodec.BuildUpload(m["home"], m["items"] as JArray);
                var s = row.Snapshot;
                var inFlight = MissionEdit.InFlightAuto(s.Armed, s.Mode);
                // the count the vehicle reports with every MISSION_CURRENT; the cache decides only if it matches
                var onVehicle = inFlight ? CachedMission(row, s.MissionCount > 0 ? s.MissionCount : row.Mav.wps.Count) : null;
                var p = MissionEdit.Plan(onVehicle == null ? null : onVehicle.Select(KeyOf).ToList(), list.Select(KeyOf).ToList(), s.CurrentWp, inFlight);
                reply["ok"] = true;
                reply["method"] = p.Method.ToString();
                reply["sent"] = p.ItemsSent;
                reply["ranges"] = new JArray(p.Ranges.Select(r => new JArray(r[0], r[1])));
                reply["current"] = s.CurrentWp;
                reply["newCurrent"] = p.NewCurrent;
                reply["resend"] = p.ResendCurrent;
                reply["why"] = p.Why;
                reply["known"] = onVehicle != null;   // false: the mission is read from the vehicle first
            }
            catch (Exception ex)
            {
                reply["ok"] = false;
                reply["why"] = ex.Message;
            }

            PostPlan(reply);
        }

        /// <summary>Runs the in-flight write. Called from PlanWrite instead of the full upload when the vehicle is flying AUTO.</summary>
        private void EditInFlight(FleetRow row, List<Locationwp> list, List<Locationwp> fenceList, List<Locationwp> rallyList, bool fenceOn, double? fenceAlt)
        {
            _planBusy = true;
            var port = row.Port;
            var mav = row.Mav;
            var sysid = mav.sysid;
            var compid = mav.compid;
            var name = row.Name;
            var useInt = (mav.cs.capabilities & (uint)MAVLink.MAV_PROTOCOL_CAPABILITY.MISSION_INT) > 0;
            Action<int, string> prog = (pct, text) => PostPlan(new JObject { ["type"] = "planProgress", ["op"] = "write", ["pct"] = pct, ["text"] = text });

            Task.Run(async () =>
            {
                string heldIn = null;
                try
                {
                    // 1. what the vehicle holds: the cache when it covers the count the vehicle reports, else read it
                    prog(2, "Checking the mission on " + name);
                    int count = await port.getWPCountAsync(sysid, compid, MAVLink.MAV_MISSION_TYPE.MISSION).ConfigureAwait(false);
                    var onVehicle = CachedMission(row, count);
                    if (onVehicle == null)
                    {
                        prog(5, "Reading the mission from " + name);
                        onVehicle = await mav_mission.download(port, sysid, compid, MAVLink.MAV_MISSION_TYPE.MISSION,
                            (pct, text) => prog(5 + pct / 5, "Reading: " + text)).ConfigureAwait(false);
                    }

                    var s = row.Snapshot;
                    if (!MissionEdit.InFlightAuto(s.Armed, s.Mode))
                        throw new InvalidOperationException(name + " left AUTO (" + s.Mode + ") before the edit started: nothing written, write again");
                    var draft = list.Select(KeyOf).ToList();
                    var plan = MissionEdit.Plan(onVehicle.Select(KeyOf).ToList(), draft, s.CurrentWp, true);
                    string note;

                    switch (plan.Method)
                    {
                        case MissionEditMethod.None:
                            note = name + " already flies this mission: nothing sent";
                            break;

                        case MissionEditMethod.Partial:
                        {
                            int done = 0;
                            foreach (var r in plan.Ranges)
                            {
                                prog(30 + 50 * done / Math.Max(1, plan.ItemsSent), "Sending items " + r[0] + (r[1] > r[0] ? "–" + r[1] : ""));
                                await PartialWrite(port, sysid, compid, list, r[0], r[1], useInt).ConfigureAwait(false);
                                done += r[1] - r[0] + 1;
                            }

                            prog(85, "Reading back");
                            await Verify(port, sysid, compid, draft, plan.Ranges.SelectMany(r => Enumerable.Range(r[0], r[1] - r[0] + 1))).ConfigureAwait(false);
                            if (plan.ResendCurrent)
                                await port.setWPCurrentAsync(sysid, compid, (ushort)plan.NewCurrent).ConfigureAwait(false);
                            note = "Updated in flight: " + plan.ItemsSent + " of " + (list.Count - 1) + " items sent and checked" +
                                   (plan.ResendCurrent ? "; still flying to item " + plan.NewCurrent + " (leg restarted)" : "") + "; " + name + " stayed in AUTO";
                            break;
                        }

                        case MissionEditMethod.HoldAndRewrite:
                        {
                            // 2. hold where it is: the class's hold mode (LOITER / BRAKE / HOLD / QLOITER), as PAUSE uses when the
                            //    pause command is refused
                            var cls = FlightActions.Classify(mav.cs.firmware.ToString());
                            var modes = MissionPlanner.ArduPilot.Common.getModesList(mav.cs.firmware).Select(x => x.Value).ToList();
                            var hm = HoldLogic.HoldMode(cls, "AUTO", (int)mav.aptype, modes);
                            if (hm == null)
                                throw new InvalidOperationException("no hold mode on this firmware: insert or delete items on the ground, or move them instead");
                            prog(25, "Holding " + name + " in " + hm);
                            port.setMode(sysid, compid, hm);
                            heldIn = hm;
                            await WaitMode(row, hm, 4000).ConfigureAwait(false);
                            MainV2.instance.BeginInvokeIfRequired(() => _alerts.Add(name, HealthLevel.Caution, "Holding in " + hm + " while the mission is rewritten"));

                            // 3. the whole mission (MISSION_COUNT truncates to the new length), then read back from the first change
                            await mav_mission.upload(port, sysid, compid, MAVLink.MAV_MISSION_TYPE.MISSION, list,
                                (pct, text) => prog(30 + pct / 2, "Rewriting: " + text)).ConfigureAwait(false);
                            foreach (var k in mav.wps.Keys.Where(k => k >= list.Count).ToList())
                            {
                                MAVLink.mavlink_mission_item_int_t gone;
                                mav.wps.TryRemove(k, out gone);
                            }

                            prog(82, "Reading back");
                            await Verify(port, sysid, compid, draft, Enumerable.Range(Math.Max(1, plan.FirstChange), list.Count - Math.Max(1, plan.FirstChange))).ConfigureAwait(false);

                            // 4. where it carries on, then AUTO again (MIS_RESTART 0 resumes at the current item)
                            prog(94, "Resuming at item " + plan.NewCurrent);
                            await port.setWPCurrentAsync(sysid, compid, (ushort)plan.NewCurrent).ConfigureAwait(false);
                            port.setMode(sysid, compid, "AUTO");
                            await WaitMode(row, "AUTO", 4000).ConfigureAwait(false);
                            heldIn = null;
                            note = "Updated in flight: " + name + " held in " + hm + ", " + (list.Count - 1) + " items rewritten and checked, resumed AUTO at item " + plan.NewCurrent;
                            break;
                        }

                        default:
                            throw new InvalidOperationException("not an in-flight edit");
                    }

                    // the fence and rally points go up whole, as on the ground (ArduPilot checks a new fence before it replaces the old one)
                    if (fenceList != null)
                    {
                        await mav_mission.upload(port, sysid, compid, MAVLink.MAV_MISSION_TYPE.FENCE, fenceList, (pct, text) => prog(97, "Fence: " + text)).ConfigureAwait(false);
                        note += fenceList.Count == 0 ? "; fence removed" : "; fence written (" + fenceList.Count + " items)";
                        if (fenceList.Count > 0 && fenceOn)
                            note += await EnableFence(port, sysid, compid, fenceAlt).ConfigureAwait(false);
                        else if (fenceList.Count == 0)
                            note += await DisableFence(port, sysid, compid).ConfigureAwait(false);
                    }

                    if (rallyList != null)
                    {
                        await mav_mission.upload(port, sysid, compid, MAVLink.MAV_MISSION_TYPE.RALLY, rallyList, (pct, text) => prog(98, "Rally: " + text)).ConfigureAwait(false);
                        note += "; " + rallyList.Count + " rally point" + (rallyList.Count > 1 ? "s" : "") + " written";
                    }

                    var n = note;
                    MainV2.instance.BeginInvokeIfRequired(() => _alerts.Add(name, HealthLevel.Ok, n));
                    PlanResult("write", true, n);
                }
                catch (Exception ex)
                {
                    log.Error("OpsGCS in-flight edit", ex);
                    var why = (ex.InnerException ?? ex).Message;
                    // a vehicle left holding is not sent back to AUTO on a mission that failed its check: the operator decides
                    var text = heldIn != null
                        ? "In-flight edit failed: " + why + ". " + name + " is HOLDING in " + heldIn + ". Read the mission back and check it before CONTINUE"
                        : "In-flight edit failed: " + why + ". " + name + " flies on with what it holds; read it back to see";
                    MainV2.instance.BeginInvokeIfRequired(() => _alerts.Add(name, HealthLevel.Warning, text));
                    PlanResult("write", false, text);
                }
                finally
                {
                    _planBusy = false;
                }
            });
        }

        /// <summary>
        /// Items a..b (inclusive) over MISSION_WRITE_PARTIAL_LIST. The end index is the last item sent: Mission Planner's own
        /// uploadPartial asks for one item more, which leaves the vehicle waiting 8 s for it and then reporting a timeout.
        /// </summary>
        private static async Task PartialWrite(MAVLinkInterface port, uint sysid, byte compid, IList<Locationwp> list, int a, int b, bool useInt)
        {
            int asked = -1;
            for (int attempt = 0; attempt < 2 && asked < 0; attempt++)
            {
                await port.setWPPartialUpdateAsync(sysid, compid, (ushort)a, (ushort)b, MAVLink.MAV_MISSION_TYPE.MISSION).ConfigureAwait(false);
                try
                {
                    // wait for the vehicle's first request: answering before it arrives makes that request look like a resend
                    asked = await port.getRequestedWPNoAsync(sysid, compid).ConfigureAwait(false);
                }
                catch (TimeoutException)
                {
                    asked = -1;
                }
            }

            if (asked < 0)
                throw new TimeoutException("the vehicle did not take the update (no request for item " + a + ")");
            if (asked != a)
                throw new InvalidOperationException("the vehicle asked for item " + asked + " instead of " + a);

            for (int i = a; i <= b; i++)
            {
                var w = list[i];
                var res = await port.setWPAsync(sysid, compid, w, (ushort)i, (MAVLink.MAV_FRAME)w.frame, 0, 1, useInt, MAVLink.MAV_MISSION_TYPE.MISSION).ConfigureAwait(false);
                if (res == MAVLink.MAV_MISSION_RESULT.MAV_MISSION_ACCEPTED)
                    continue;
                if (res == MAVLink.MAV_MISSION_RESULT.MAV_MISSION_INVALID_SEQUENCE)
                {
                    // a request crossed the item on the link: carry on from what the vehicle asks for now
                    var next = await port.getRequestedWPNoAsync(sysid, compid).ConfigureAwait(false);
                    if (next < a || next > b)
                        throw new InvalidOperationException("item " + i + " out of step (the vehicle asks for " + next + ")");
                    i = next - 1;
                    continue;
                }

                throw new InvalidOperationException("item " + i + " (" + (MAVLink.MAV_CMD)w.id + ") refused: " + res);
            }
        }

        /// <summary>Reads the given items back one by one and throws when any is not what was written.</summary>
        private static async Task Verify(MAVLinkInterface port, uint sysid, byte compid, IList<MissionItemKey> draft, IEnumerable<int> indexes)
        {
            var back = new Dictionary<int, MissionItemKey>();
            foreach (var i in indexes.Distinct())
            {
                if (i < 1 || i >= draft.Count)
                    continue;
                back[i] = KeyOf(await port.getWPAsync(sysid, compid, (ushort)i, MAVLink.MAV_MISSION_TYPE.MISSION).ConfigureAwait(false));
            }

            var bad = MissionEdit.Mismatches(back, draft);
            if (bad.Count > 0)
                throw new InvalidOperationException("read back differs at item" + (bad.Count > 1 ? "s " : " ") + string.Join(", ", bad.Take(8)));
        }

        private static async Task WaitMode(FleetRow row, string mode, int ms)
        {
            var end = DateTime.UtcNow.AddMilliseconds(ms);
            while (DateTime.UtcNow < end)
            {
                if (string.Equals((row.Mav.cs.mode ?? "").Trim(), mode, StringComparison.OrdinalIgnoreCase))
                    return;
                await Task.Delay(100).ConfigureAwait(false);
            }

            throw new TimeoutException("the vehicle did not report " + mode + " within " + ms / 1000 + " s");
        }
    }
}
