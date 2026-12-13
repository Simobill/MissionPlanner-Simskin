using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using MissionPlanner.ArduPilot;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// PAUSE / RESUME (mode bar), HOLD ALL, and the hold time/battery limit.
    /// PAUSE: AUTO or GUIDED only. DO_PAUSE_CONTINUE(0) first; if refused, AUTO switches to the class's hold mode and
    /// GUIDED re-targets at its present position. RESUME undoes it the same way: continue, back to the previous mode,
    /// or the last GO TO target again. A mode change made elsewhere ends the hold record.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private class HoldRec
        {
            public HoldHow How;
            public string PrevMode;   // AUTO / GUIDED
            public string HeldMode;   // the mode the vehicle sits in while held
            public DateTime Since, Clock;
            public bool Asked, BattAcked;
            public double TLat = double.NaN, TLon, TAlt; // GO TO target, for resuming a GUIDED hold
        }

        private readonly ConcurrentDictionary<string, HoldRec> _holds = new ConcurrentDictionary<string, HoldRec>();
        private readonly ConcurrentDictionary<string, double[]> _gotoTarget = new ConcurrentDictionary<string, double[]>();
        private double _holdMin = 10;
        private int _holdBatt = 30;
        private string _holdAct = "ask";

        private void NoteGotoTarget(string key, double lat, double lon, double alt)
        {
            _gotoTarget[key] = new[] { lat, lon, alt };
            HoldRec h;
            _holds.TryRemove(key, out h); // a new GO TO replaces a held one
        }

        private bool HandleHoldMessage(string type, JObject m)
        {
            switch (type)
            {
                case "pause":
                {
                    var row = FindRow((string)m["key"]);
                    if (row == null) return true;
                    Task.Run(() =>
                    {
                        string why;
                        var ok = Pause(row, out why);
                        MainV2.instance.BeginInvokeIfRequired(() => PostActionResult(Key(row), "pause", ok, why));
                    });
                    return true;
                }

                case "resume":
                {
                    var row = FindRow((string)m["key"]);
                    if (row == null) return true;
                    Task.Run(() =>
                    {
                        string why;
                        var ok = Resume(row, out why);
                        MainV2.instance.BeginInvokeIfRequired(() => PostActionResult(Key(row), "resume", ok, why));
                    });
                    return true;
                }

                case "holdAll":
                {
                    var rows = BuildRows();
                    Task.Run(() =>
                    {
                        var held = new List<string>();
                        var left = new List<string>();
                        foreach (var r in rows)
                        {
                            var s = r.Snapshot;
                            if (s == null || !s.Connected || !s.Armed)
                                continue;
                            if (_holds.ContainsKey(Key(r)))
                            {
                                held.Add(r.Name + " (already)");
                                continue;
                            }

                            if (!HoldLogic.CanPause(s.Mode, s.Armed))
                            {
                                left.Add(r.Name + " " + (s.Mode ?? "?").ToUpperInvariant());
                                continue;
                            }

                            string why;
                            var ok = Pause(r, out why);
                            Track(Key(r), "pause", "HOLD ALL", ok, why);
                            if (ok)
                                held.Add(r.Name);
                            else
                                left.Add(r.Name + ": " + why);
                        }

                        var text = "HOLD ALL: " + (held.Count > 0 ? "held " + string.Join(", ", held) : "nothing to hold") +
                                   (left.Count > 0 ? " · left as they are: " + string.Join("; ", left) : "");
                        _alerts.Add("GCS", left.Any(x => x.Contains(":")) ? HealthLevel.Warning : HealthLevel.Ok, text);
                        MainV2.instance.BeginInvokeIfRequired(() => _web.Post(new JObject { ["type"] = "holdAllResult", ["text"] = text, ["held"] = held.Count }));
                    });
                    return true;
                }

                case "gotoMask":
                {
                    // GO TO overlay: where the vehicle cannot fly in a straight line at its present altitude
                    var row = FindRow((string)m["key"]);
                    if (row == null || row.Snapshot == null || !row.Snapshot.HasPosition) return true;
                    var sn = row.Snapshot;
                    double so = m.Value<double>("s"), we = m.Value<double>("w"), no = m.Value<double>("n"), ea = m.Value<double>("e");
                    int nx = m.Value<int?>("nx") ?? 64, ny = m.Value<int?>("ny") ?? 48;
                    var seq = m.Value<int?>("seq") ?? 0;
                    var key = Key(row);
                    var alt = sn.AltAmsl;
                    var clr = _cfg.Terrain != null ? _cfg.Terrain.ClearanceM : 30;
                    double vla = sn.Lat, vlo = sn.Lon;
                    Task.Run(() =>
                    {
                        string grid = null, why = null;
                        try
                        {
                            Func<double, double, double?> terr = (la, lo) =>
                            {
                                var a = srtm.getAltitude(la, lo);
                                if (a == null) return null;
                                if (a.currenttype == srtm.tiletype.valid) return a.alt;
                                if (a.currenttype == srtm.tiletype.ocean) return 0;
                                return null;
                            };
                            grid = GotoMask.Compute(terr, so, we, no, ea, vla, vlo, alt, clr, nx, ny);
                        }
                        catch (Exception ex)
                        {
                            why = ex.Message;
                        }

                        MainV2.instance.BeginInvokeIfRequired(() => _web.Post(new JObject
                        {
                            ["type"] = "gotoMask", ["key"] = key, ["seq"] = seq, ["s"] = so, ["w"] = we, ["n"] = no, ["e"] = ea, ["nx"] = nx, ["ny"] = ny,
                            ["grid"] = grid, ["alt"] = Math.Round(alt), ["clr"] = clr, ["why"] = why
                        }));
                    });
                    return true;
                }

                case "holdPrefs":
                    _holdMin = Math.Max(0, Math.Min(240, m.Value<double?>("min") ?? 10));
                    _holdBatt = Math.Max(0, Math.Min(90, m.Value<int?>("batt") ?? 30));
                    _holdAct = (string)m["act"] == "rtl" ? "rtl" : "ask";
                    return true;

                case "holdExtend":
                {
                    HoldRec h;
                    if (_holds.TryGetValue((string)m["key"] ?? "", out h))
                    {
                        h.Clock = DateTime.UtcNow; // the time limit counts again from now
                        h.Asked = false;
                        if (m.Value<bool?>("batt") == true)
                            h.BattAcked = true;  // the operator saw the battery warning: not asked again for this hold
                    }

                    return true;
                }
            }

            return false;
        }

        private static string Key(FleetRow r)
        {
            return r.Mav.sysid + ":" + r.Mav.compid;
        }

        /// <summary>Runs off the UI thread.</summary>
        private bool Pause(FleetRow r, out string why)
        {
            why = null;
            var s = r.Snapshot;
            var mode = (s.Mode ?? "").ToUpperInvariant();
            if (!HoldLogic.CanPause(mode, s.Armed))
            {
                why = "only a vehicle in MISSION (AUTO) or GO TO (GUIDED) is paused; it is in " + mode;
                return false;
            }

            var port = r.Port;
            var mav = r.Mav;
            var rec = new HoldRec { PrevMode = mode, HeldMode = mode, Since = DateTime.UtcNow, Clock = DateTime.UtcNow };
            double[] tgt;
            if (_gotoTarget.TryGetValue(Key(r), out tgt))
            {
                rec.TLat = tgt[0];
                rec.TLon = tgt[1];
                rec.TAlt = tgt[2];
            }

            bool ok;
            try
            {
                // a fixed-wing plane can acknowledge DO_PAUSE_CONTINUE and fly on (seen in SITL): planes go straight to
                // their hold (LOITER round where they are, GUIDED here when on a GO TO)
                ok = FlightActions.Classify(mav.cs.firmware.ToString()) != VehicleClass.Plane &&
                     port.doCommand((byte)mav.sysid, mav.compid, MAVLink.MAV_CMD.DO_PAUSE_CONTINUE, 0, 0, 0, 0, 0, 0, 0);
            }
            catch
            {
                ok = false;
            }

            if (ok)
            {
                rec.How = HoldHow.PauseCommand;
            }
            else
            {
                var cls = FlightActions.Classify(mav.cs.firmware.ToString());
                try
                {
                    if (mode == "GUIDED" && cls != VehicleClass.Rover)
                    {
                        // GUIDED to where it is now: a plane circles it, a copter stops there
                        port.setGuidedModeWP((byte)mav.sysid, mav.compid, new Locationwp
                        {
                            id = (ushort)MAVLink.MAV_CMD.WAYPOINT, lat = s.Lat, lng = s.Lon, alt = (float)s.AltM
                        }, false);
                        rec.How = HoldHow.GuidedHere;
                    }
                    else
                    {
                        var hm = HoldLogic.HoldMode(cls, mode, (int)mav.aptype, MissionPlanner.ArduPilot.Common.getModesList(mav.cs.firmware).Select(x => x.Value));
                        if (hm == null)
                        {
                            why = "pause refused and no hold mode on this firmware";
                            return false;
                        }

                        port.setMode((byte)mav.sysid, mav.compid, hm);
                        rec.How = HoldHow.HoldMode;
                        rec.HeldMode = hm;
                    }
                }
                catch (Exception ex)
                {
                    why = ex.Message;
                    return false;
                }
            }

            _holds[Key(r)] = rec;
            _alerts.Add(r.Name, HealthLevel.Caution, "PAUSED (" + Describe(rec) + "). RESUME continues the " + (rec.PrevMode == "AUTO" ? "mission" : "GO TO"));
            return true;
        }

        private static string Describe(HoldRec h)
        {
            return h.How == HoldHow.PauseCommand ? "pause command, still " + h.PrevMode
                : h.How == HoldHow.HoldMode ? h.HeldMode + " at its position"
                : "GUIDED at its position";
        }

        private bool Resume(FleetRow r, out string why)
        {
            why = null;
            HoldRec h;
            if (!_holds.TryGetValue(Key(r), out h))
            {
                why = "not paused from this GCS";
                return false;
            }

            var port = r.Port;
            var mav = r.Mav;
            try
            {
                bool ok;
                switch (h.How)
                {
                    case HoldHow.PauseCommand:
                        ok = port.doCommand((byte)mav.sysid, mav.compid, MAVLink.MAV_CMD.DO_PAUSE_CONTINUE, 1, 0, 0, 0, 0, 0, 0);
                        break;
                    case HoldHow.HoldMode:
                        port.setMode((byte)mav.sysid, mav.compid, h.PrevMode); // AUTO carries on at the current waypoint
                        ok = true;
                        break;
                    default:
                        if (double.IsNaN(h.TLat))
                        {
                            why = "no GO TO target to resume to: set a new one";
                            return false;
                        }

                        port.setGuidedModeWP((byte)mav.sysid, mav.compid, new Locationwp
                        {
                            id = (ushort)MAVLink.MAV_CMD.WAYPOINT, lat = h.TLat, lng = h.TLon, alt = (float)h.TAlt
                        }, false);
                        ok = true;
                        break;
                }

                if (!ok)
                {
                    why = "rejected by the vehicle";
                    return false;
                }
            }
            catch (Exception ex)
            {
                why = ex.Message;
                return false;
            }

            _holds.TryRemove(Key(r), out h);
            _alerts.Add(r.Name, HealthLevel.Ok, "RESUMED " + (h.PrevMode == "AUTO" ? "mission" : "GO TO"));
            return true;
        }

        /// <summary>
        /// Called with every state post (UI thread): drops holds that were ended elsewhere, adds the page fields, and
        /// applies the hold limit (ask the operator, or RTL).
        /// </summary>
        private void HoldTick(FleetRow r, JObject vj)
        {
            OrbitRadiusTick(r);
            HoldRec h;
            var key = Key(r);
            if (!_holds.TryGetValue(key, out h))
                return;
            var s = r.Snapshot;
            if (s == null || !HoldLogic.StillHeld(h.HeldMode, s.Mode, s.Armed))
            {
                _holds.TryRemove(key, out h);
                return;
            }

            var mins = (DateTime.UtcNow - h.Since).TotalMinutes;
            vj["paused"] = new JObject { ["how"] = Describe(h), ["prev"] = h.PrevMode, ["min"] = Math.Round(mins, 1) };

            if (h.Asked)
                return;
            var reason = HoldLogic.Expired((DateTime.UtcNow - h.Clock).TotalMinutes, _holdMin, h.BattAcked ? -1 : s.BatteryRemainingPct, _holdBatt);
            if (reason == null)
                return;
            h.Asked = true;
            if (_holdAct == "rtl")
            {
                _alerts.Add(r.Name, HealthLevel.Warning, "Hold limit: " + reason + ". RETURN sent");
                var port = r.Port;
                var mav = r.Mav;
                Task.Run(() =>
                {
                    try
                    {
                        port.setMode((byte)mav.sysid, mav.compid, "RTL");
                    }
                    catch (Exception ex)
                    {
                        _alerts.Add(r.Name, HealthLevel.Warning, "Hold limit RETURN failed: " + ex.Message);
                    }
                });
                _holds.TryRemove(key, out h);
            }
            else
            {
                _alerts.Add(r.Name, HealthLevel.Warning, "Hold limit: " + reason + ". Return or keep holding?");
                _web.Post(new JObject { ["type"] = "holdExpired", ["key"] = key, ["name"] = r.Name, ["why"] = reason, ["batt"] = reason.StartsWith("battery") });
            }
        }
    }
}
