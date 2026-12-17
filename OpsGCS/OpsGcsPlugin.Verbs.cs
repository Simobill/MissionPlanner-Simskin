using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Phase 2 of the mission tools revamp: operational verbs translated to MAVLink by commands.json (CommandTable),
    /// sent to one or several vehicles. Each vehicle's state post carries what every verb would send it now, or why it
    /// is not offered, so the page can show the translation before anything is sent.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private CommandTable _cmdTable;
        private FileSystemWatcher _cmdWatch;
        private volatile bool _cmdReloadPending;
        private readonly ConcurrentDictionary<string, TaskState> _taskNow = new ConcurrentDictionary<string, TaskState>();

        /// <summary>The verbs each vehicle's state post describes, in mode-bar order.</summary>
        private static readonly string[] VerbOrder = { "start", "continue", "hold", "loiter", "restart", "skip", "goto", "orbit", "circle", "alt", "speed", "lookAt", "return", "land" };

        private CommandTable Commands()
        {
            if (_cmdTable != null)
                return _cmdTable;
            _cmdTable = new CommandTable(Path.Combine(Settings.GetUserDataDirectory(), "OpsGCS", CommandTable.FileName));
            _cmdTable.Load();
            if (_cmdTable.Upgraded != null)
                _alerts.Add("GCS", HealthLevel.Unknown, _cmdTable.Upgraded);
            try
            {
                _cmdWatch = new FileSystemWatcher(Path.GetDirectoryName(_cmdTable.Path), CommandTable.FileName)
                {
                    NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size
                };
                FileSystemEventHandler h = (s, e) => CommandsChanged();
                _cmdWatch.Changed += h;
                _cmdWatch.Created += h;
                _cmdWatch.Renamed += (s, e) => CommandsChanged();
                _cmdWatch.EnableRaisingEvents = true;
            }
            catch
            {
                // RELOAD in PREFERENCES still works
            }

            return _cmdTable;
        }

        private void CommandsChanged()
        {
            if (_cmdReloadPending)
                return;
            _cmdReloadPending = true;
            Task.Delay(600).ContinueWith(_ => MainV2.instance.BeginInvokeIfRequired(() =>
            {
                _cmdReloadPending = false;
                _cmdTable.Load();
                PostCommands(_cmdTable.LoadError == null ? CommandTable.FileName + " changed outside: reloaded" : null);
            }));
        }

        private void PostCommands(string done)
        {
            var t = Commands();
            _web.Post(new JObject
            {
                ["type"] = "cmdTable", ["path"] = t.Path, ["error"] = t.LoadError, ["done"] = done,
                ["verbs"] = new JArray(t.Verbs.Properties().Select(p => new JObject { ["id"] = p.Name, ["label"] = (string)p.Value["label"] ?? p.Name }))
            });
        }

        /// <summary>Adds "verbs" to a vehicle's state: per verb, ok + what it sends, or why not.</summary>
        private void AddVerbs(FleetRow r, JObject vj, TaskState ts, bool airborne)
        {
            var key = r.Mav.sysid + ":" + r.Mav.compid;
            _taskNow[key] = ts;
            var cls = FlightActions.Classify(r.Mav.cs.firmware.ToString());
            var o = new JObject();
            var table = Commands();
            foreach (var verb in VerbOrder)
            {
                if (table.Verbs[verb] == null)
                    continue;
                var res = table.Resolve(verb, cls, ts.Kind, _holds.ContainsKey(key), airborne);
                o[verb] = res.Ok
                    ? new JObject { ["ok"] = true, ["label"] = res.Label, ["sends"] = res.Sends }
                    : new JObject { ["ok"] = false, ["label"] = res.Label, ["why"] = res.Why };
            }

            vj["verbs"] = o;
        }

        private bool HandleVerbMessage(string type, JObject m)
        {
            switch (type)
            {
                case "cmdTableGet":
                    PostCommands(null);
                    return true;
                case "cmdTableReload":
                    Commands().Load();
                    PostCommands(Commands().LoadError == null ? "Reloaded " + CommandTable.FileName : null);
                    return true;
                case "cmdTableOpen":
                    try
                    {
                        if (m.Value<bool?>("folder") == true)
                            Process.Start("explorer.exe", "/select,\"" + Commands().Path + "\"");
                        else
                            Process.Start("notepad.exe", "\"" + Commands().Path + "\"");
                    }
                    catch (Exception ex)
                    {
                        _alerts.Add("GCS", HealthLevel.Caution, "Could not open " + Commands().Path + ": " + ex.Message);
                    }

                    return true;
                case "verb":
                    SendVerb((string)m["verb"], (m["keys"] as JArray)?.Select(k => (string)k).ToList() ?? new List<string>(), m["args"] as JObject ?? new JObject());
                    return true;
            }

            return false;
        }

        /// <summary>Resolves the verb for each vehicle and sends what the table says; reports who got what.</summary>
        private void SendVerb(string verb, List<string> keys, JObject a)
        {
            var args = new Dictionary<string, double>();
            foreach (var p in a.Properties())
                if (p.Value.Type == JTokenType.Float || p.Value.Type == JTokenType.Integer)
                    args[p.Name] = p.Value.Value<double>();

            var sent = new List<string>();
            var skipped = new List<string>();
            var label = verb;
            // fleet order, so slots / altitudes / start times follow the FLEET list
            var order = BuildRows().Select(x => x.Mav.sysid + ":" + x.Mav.compid).ToList();
            keys = keys.Distinct().OrderBy(k => order.IndexOf(k) < 0 ? int.MaxValue : order.IndexOf(k)).ToList();
            var willGo = keys.Where(k =>
            {
                var rr = FindRow(k);
                TaskState t0;
                if (rr == null || rr.Snapshot == null || !rr.Snapshot.Connected || !_taskNow.TryGetValue(k, out t0))
                    return false;
                var ss = rr.Snapshot;
                return Commands().Resolve(verb, FlightActions.Classify(rr.Mav.cs.firmware.ToString()), t0.Kind, _holds.ContainsKey(k), ss.Armed && (ss.AltM > 2 || ss.GroundSpeedMs > 1.5)).Ok;
            }).ToList();
            var multi = willGo.Count > 1;
            var startAt = DateTime.UtcNow;
            foreach (var key in keys)
            {
                var row = FindRow(key);
                if (row == null || row.Snapshot == null || !row.Snapshot.Connected)
                {
                    skipped.Add(key + ": not connected");
                    continue;
                }

                TaskState ts;
                if (!_taskNow.TryGetValue(key, out ts))
                    ts = new TaskState { Kind = TaskStateKind.Unknown };
                var s = row.Snapshot;
                var airborne = s.Armed && (s.AltM > 2 || s.GroundSpeedMs > 1.5);
                var res = Commands().Resolve(verb, FlightActions.Classify(row.Mav.cs.firmware.ToString()), ts.Kind, _holds.ContainsKey(key), airborne);
                label = res.Label ?? verb.ToUpperInvariant();
                if (!res.Ok)
                {
                    skipped.Add(row.Name + ": " + res.Why);
                    continue;
                }

                var idx = willGo.IndexOf(key);
                if (multi && verb == "start" && idx > 0)
                {
                    // staggered START: the first now, each next one _multiStartSec later
                    _pendingStart[key] = startAt.AddSeconds(MultiPlan.StaggerSec(idx, _multiStartSec));
                    sent.Add(row.Name + " in " + Math.Round(MultiPlan.StaggerSec(idx, _multiStartSec)) + " s");
                    continue;
                }

                if (multi && verb == "return")
                {
                    string what;
                    if (StackedReturn(row, idx, out what))
                    {
                        sent.Add(row.Name + " (" + what + ")");
                        continue;
                    }

                    if (what != null)
                        _alerts.Add(row.Name, HealthLevel.Caution, what);
                }

                string slotNote = null;
                var own = multi ? MultiArgs(verb, row, idx, willGo.Count, a, out slotNote) : null;
                var va = own ?? a;
                var vargs = args;
                if (own != null)
                {
                    vargs = new Dictionary<string, double>();
                    foreach (var p in own.Properties())
                        if (p.Value.Type == JTokenType.Float || p.Value.Type == JTokenType.Integer)
                            vargs[p.Name] = p.Value.Value<double>();
                }

                // every way into GO TO / ORBIT (verb bar, right-click, targets, several vehicles) gets the terrain check
                if ((verb == "goto" || verb == "orbit") && va["lat"] != null && va["lon"] != null && s.HasPosition && va.Value<bool?>("force") != true)
                {
                    string note;
                    var alt = verb == "goto" && va["value"] != null ? (s.HasHome ? s.HomeAltAmsl : s.AltAmsl - s.AltM) + va.Value<double>("value") : s.AltAmsl;
                    var radius = verb == "orbit" ? va.Value<double?>("value") ?? 0 : 0;
                    var clr = _cfg.Terrain != null ? _cfg.Terrain.ClearanceM : 30;
                    var block = GotoMask.PathCheck(TerrainOrNull, s.Lat, s.Lon, va.Value<double>("lat"), va.Value<double>("lon"), alt, clr, radius, out note);
                    if (block != null)
                    {
                        skipped.Add(row.Name + ": " + block + ". Climb first");
                        Track(key, verb, label, false, block);
                        continue;
                    }

                    if (note != null)
                        _alerts.Add(row.Name, HealthLevel.Caution, label + ": " + note);
                }

                sent.Add(row.Name + (slotNote != null ? " (" + slotNote + ")" : ""));
                _alerts.Add(row.Name, HealthLevel.Unknown, label + " → " + res.Sends + (slotNote != null ? " · " + slotNote : ""));
                // a new command for this vehicle ends any staggered START or stacked RETURN still waiting for it
                DateTime pd;
                ReturnLeg pl;
                _pendingStart.TryRemove(key, out pd);
                _returnLegs.TryRemove(key, out pl);
                Execute(row, res, vargs, va);
            }

            var text = label + ": " + (sent.Count > 0 ? "sent to " + string.Join(", ", sent) : "sent to none") +
                       (skipped.Count > 0 ? " · not sent: " + string.Join("; ", skipped) : "");
            if (skipped.Count > 0 && keys.Count > 1)
                _alerts.Add("GCS", sent.Count == 0 ? HealthLevel.Caution : HealthLevel.Ok, text);
            _web.Post(new JObject { ["type"] = "verbResult", ["verb"] = verb, ["text"] = text, ["sent"] = sent.Count, ["skipped"] = skipped.Count });
        }

        /// <summary>
        /// Runs the plan's steps in order. mode / cmd / wp go out from a worker thread and stop at the first refusal,
        /// then orElse runs. act / pause / resume hand over to the GCS's own handlers (with their checks), which
        /// report their own result.
        /// </summary>
        private void Execute(FleetRow row, CommandTable.Resolved res, Dictionary<string, double> args, JObject a)
        {
            var key = row.Mav.sysid + ":" + row.Mav.compid;
            var port = row.Port;
            var mav = row.Mav;
            var handsOver = res.Steps.OfType<JObject>().Any(x => x["act"] != null || x["pause"] != null || x["resume"] != null);
            if (!handsOver)
                Track(key, res.Verb, res.Label, null, null, res.Expect);

            Task.Run(() =>
            {
                string why;
                var ok = RunSteps(key, port, mav, res.Steps, args, a, out why);
                if (!ok && res.OrElse.Count > 0)
                {
                    _alerts.Add(row.Name, HealthLevel.Caution, res.Label + ": " + why + "; trying " + CommandTable.Describe(res.OrElse));
                    ok = RunSteps(key, port, mav, res.OrElse, args, a, out why);
                }

                if (!handsOver)
                {
                    CommandTrack t;
                    if (_cmds.TryGetValue(key, out t) && t.Verb == res.Verb)
                    {
                        if (!ok)
                        {
                            t.Accepted = false;
                            t.Why = why;
                        }
                        else if (t.Accepted == null && res.Steps.OfType<JObject>().Any(x => x["cmd"] != null || x["wp"] != null))
                        {
                            t.Accepted = true; // a COMMAND_ACK / MISSION_CURRENT answered
                        }
                    }
                }

                _alerts.Add(row.Name, ok ? HealthLevel.Ok : HealthLevel.Warning, res.Label + (ok ? " accepted" : " refused: " + why));
            });
        }

        private static double? TerrainOrNull(double lat, double lon)
        {
            try
            {
                var a = srtm.getAltitude(lat, lon);
                if (a == null) return null;
                if (a.currenttype == srtm.tiletype.valid) return a.alt;
                if (a.currenttype == srtm.tiletype.ocean) return 0;
                return null;
            }
            catch
            {
                return null;
            }
        }

        private bool RunSteps(string key, MAVLinkInterface port, MAVState mav, JArray steps, Dictionary<string, double> args, JObject a, out string why)
        {
            why = null;
            foreach (var s in steps.OfType<JObject>())
            {
                try
                {
                    if (s["mode"] != null)
                    {
                        var mode = (string)s["mode"];
                        if (mode == CommandTable.HoldModeToken)
                        {
                            mode = HoldLogic.HoldMode(FlightActions.Classify(mav.cs.firmware.ToString()), mav.cs.mode, (int)mav.aptype,
                                MissionPlanner.ArduPilot.Common.getModesList(mav.cs.firmware).Select(x => x.Value));
                            if (mode == null)
                            {
                                why = "no hold mode on this firmware";
                                return false;
                            }
                        }

                        port.setMode((byte)mav.sysid, mav.compid, mode);
                    }
                    else if (s["cmd"] != null)
                    {
                        var id = (MAVLink.MAV_CMD)Enum.Parse(typeof(MAVLink.MAV_CMD), (string)s["cmd"], true);
                        var p = s["p"] as JArray ?? new JArray();
                        var v = new float[7];
                        for (var i = 0; i < 7 && i < p.Count; i++)
                            v[i] = CommandTable.Param(p[i], args);
                        if (!port.doCommand((byte)mav.sysid, mav.compid, id, v[0], v[1], v[2], v[3], v[4], v[5], v[6]))
                        {
                            why = (string)s["cmd"] + " refused";
                            return false;
                        }
                    }
                    else if (s["wp"] != null)
                    {
                        var n = (int)CommandTable.Param(s["wp"], args);
                        if (!port.setWPCurrent((byte)mav.sysid, mav.compid, (ushort)Math.Max(0, n)))
                        {
                            why = "WP " + n + " refused";
                            return false;
                        }
                    }
                    else if (s["act"] != null || s["pause"] != null || s["resume"] != null)
                    {
                        // the GCS's own handlers, on the UI thread, with their own checks and result reporting
                        var msg = s["act"] != null
                            ? new JObject { ["type"] = "action", ["key"] = key, ["act"] = (string)s["act"] }
                            : new JObject { ["type"] = s["pause"] != null ? "pause" : "resume", ["key"] = key };
                        foreach (var f in new[] { "lat", "lon", "value", "alt", "name", "cam" })
                            if (a[f] != null)
                                msg[f] = a[f];
                        MainV2.instance.BeginInvokeIfRequired(() =>
                        {
                            if (!HandleActionMessage((string)msg["type"], msg))
                                HandleHoldMessage((string)msg["type"], msg);
                        });
                    }
                }
                catch (Exception ex)
                {
                    why = ex.Message;
                    return false;
                }
            }

            return true;
        }
    }
}
