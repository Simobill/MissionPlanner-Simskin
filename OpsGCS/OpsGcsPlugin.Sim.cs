using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using MissionPlanner.ArduPilot;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Web SIM: starts ArduPilot SITL (the builds Mission Planner's SIMULATION screen uses) for 1..10 vehicles at a
    /// home picked on our map, opens one TCP link per vehicle through the LINKS code so each appears in FLEET, and
    /// streams the simulators' console to the page. Engineer only.
    /// Messages: simStart {model, version, lat, lon, heading, count, speedup, wipe}, simStop, simLogGet.
    /// State: sim {phase, msg, model, count, running, instances[]}, simLog [new lines].
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private readonly object _simLock = new object();
        private readonly List<string> _simLog = new List<string>();      // ring, last 400 lines
        private readonly List<string> _simLogNew = new List<string>();   // since the last state tick
        private readonly List<Tuple<SimInstance, Process>> _simProcs = new List<Tuple<SimInstance, Process>>();
        private string _simPhase = "idle", _simMsg = "", _simModel = "";
        private int _simBusy;
        private object _sitlForDefaults;

        private static string SimDir
        {
            get { return Settings.GetUserDataDirectory() + "sitl" + Path.DirectorySeparatorChar; }
        }

        private bool HandleSimMessage(string type, JObject m)
        {
            switch (type)
            {
                case "simStart":
                    SimStart(m);
                    return true;
                case "simStop":
                    SimStop(true);
                    return true;
                case "simLogGet":
                    lock (_simLock)
                        _web.Post(new JObject { ["type"] = "simLogAll", ["lines"] = new JArray(_simLog.ToArray()) });
                    return true;
            }

            return false;
        }

        private void SimSay(string phase, string msg)
        {
            lock (_simLock)
            {
                if (phase != null)
                    _simPhase = phase;
                _simMsg = msg ?? "";
            }

            SimLog("· " + msg);
        }

        private void SimLog(string line)
        {
            if (line == null)
                return;
            line = DateTime.UtcNow.ToString("HH:mm:ss", CultureInfo.InvariantCulture) + "  " + line;
            lock (_simLock)
            {
                _simLog.Add(line);
                if (_simLog.Count > 400)
                    _simLog.RemoveRange(0, _simLog.Count - 400);
                _simLogNew.Add(line);
                if (_simLogNew.Count > 400)
                    _simLogNew.RemoveRange(0, _simLogNew.Count - 400);
            }
        }

        /// <summary>Into the 4 Hz state: phase, instances, and the console lines since the last tick.</summary>
        private void AddSimState(JObject st)
        {
            lock (_simLock)
            {
                var inst = new JArray();
                foreach (var t in _simProcs)
                {
                    bool alive;
                    try
                    {
                        alive = !t.Item2.HasExited;
                    }
                    catch
                    {
                        alive = false;
                    }

                    inst.Add(new JObject { ["i"] = t.Item1.Index, ["sysid"] = t.Item1.SysId, ["port"] = t.Item1.TcpPort, ["alive"] = alive, ["lat"] = t.Item1.Lat, ["lon"] = t.Item1.Lon });
                }

                st["sim"] = new JObject
                {
                    ["phase"] = _simPhase,
                    ["msg"] = _simMsg,
                    ["model"] = _simModel,
                    ["running"] = _simProcs.Any(),
                    ["instances"] = inst
                };
                if (_simLogNew.Count > 0)
                {
                    st["simLog"] = new JArray(_simLogNew.ToArray());
                    _simLogNew.Clear();
                }
            }
        }

        private void SimStart(JObject m)
        {
            if (_role != OpsRole.Engineer)
            {
                SimSay(null, "SIM is engineer only");
                return;
            }

            var r = new SimRequest
            {
                Model = (string)m["model"] ?? "plane",
                Version = (string)m["version"] ?? "stable",
                Lat = m.Value<double?>("lat") ?? double.NaN,
                Lon = m.Value<double?>("lon") ?? double.NaN,
                Heading = (int)Math.Round(m.Value<double?>("heading") ?? 0),
                Count = m.Value<int?>("count") ?? 1,
                Speedup = m.Value<int?>("speedup") ?? 1,
                Wipe = m.Value<bool?>("wipe") == true
            };
            var why = SimPlan.Validate(r);
            if (why != null)
            {
                SimSay("error", "Not started: " + why);
                return;
            }

            if (Interlocked.Exchange(ref _simBusy, 1) == 1)
            {
                SimSay(null, "Already starting; wait or press STOP");
                return;
            }

            // default parameters come from an instance of Mission Planner's SIMULATION screen (UI thread)
            if (_sitlForDefaults == null)
            {
                try
                {
                    _sitlForDefaults = new GCSViews.SITL();
                }
                catch (Exception ex)
                {
                    log.Info("OpsGCS sim: no SITL screen for defaults: " + ex.Message);
                }
            }

            try
            {
                r.AltAmsl = Math.Max(0, srtm.getAltitude(r.Lat, r.Lon).alt);
            }
            catch
            {
                r.AltAmsl = 0;
            }

            Task.Run(() => SimRun(r));
        }

        private async Task SimRun(SimRequest r)
        {
            try
            {
                SimStop(false);
                var model = SimPlan.Model(r.Model);
                lock (_simLock)
                    _simModel = model.Label;
                Directory.CreateDirectory(SimDir);

                var exe = SimDir + model.Exe + ".exe";
                var url = SimPlan.DownloadBase(model, r.Version);
                if (url != null)
                {
                    SimSay("downloading", "Downloading " + model.Exe + " (" + r.Version + ") from firmware.ardupilot.org");
                    var ok = await Download.getFilefromNetAsync(url + model.Exe + ".elf", exe).ConfigureAwait(false);
                    if (!ok && !File.Exists(exe))
                        throw new Exception("download failed (" + url + model.Exe + ".elf); no earlier copy to fall back on");
                    if (!ok)
                        SimSay(null, "Download failed; using the copy already on this PC");
                    foreach (var dll in SimPlan.CygwinDlls)
                    {
                        if (File.Exists(SimDir + dll) && new FileInfo(SimDir + dll).Length > 0)
                            continue;
                        await Download.getFilefromNetAsync(url + dll, SimDir + dll).ConfigureAwait(false);
                    }
                }

                if (!File.Exists(exe))
                    throw new Exception(model.Exe + ".exe is not on this PC; pick a firmware to download");

                SimSay("starting", "Getting default parameters for " + model.Label);
                var defaults = await SimDefaults(model.DefaultsKey).ConfigureAwait(false);

                var plan = SimPlan.Build(r, defaults);
                foreach (var inst in plan)
                {
                    var dir = SimDir + inst.DirName + Path.DirectorySeparatorChar;
                    Directory.CreateDirectory(dir);
                    File.WriteAllText(dir + "identity.parm", inst.IdentityParm);

                    var psi = new ProcessStartInfo
                    {
                        FileName = exe,
                        Arguments = inst.Args,
                        WorkingDirectory = dir,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    };
                    psi.EnvironmentVariables["PATH"] = SimDir + ";" + dir + ";" + Environment.GetEnvironmentVariable("PATH");
                    psi.EnvironmentVariables["HOME"] = dir;

                    SimLog("start #" + (inst.Index + 1) + ": " + model.Exe + " " + inst.Args);
                    var p = Process.Start(psi);
                    var tag = "#" + (inst.Index + 1) + " ";
                    p.OutputDataReceived += (s, e) => SimLog(tag + e.Data);
                    p.ErrorDataReceived += (s, e) => SimLog(tag + "ERR " + e.Data);
                    p.EnableRaisingEvents = true;
                    p.Exited += (s, e) => SimLog(tag + "exited");
                    p.BeginOutputReadLine();
                    p.BeginErrorReadLine();
                    lock (_simLock)
                        _simProcs.Add(Tuple.Create(inst, p));
                    try
                    {
                        // Mission Planner kills these on exit too
                        GCSViews.SITL.simulator.Add(p);
                    }
                    catch
                    {
                        // ours are killed in Exit()
                    }

                    await Task.Delay(150).ConfigureAwait(false);
                }

                SimSay("connecting", "Connecting " + plan.Count + " vehicle" + (plan.Count > 1 ? "s" : "") + " over TCP " +
                                     plan.First().TcpPort + (plan.Count > 1 ? "–" + plan.Last().TcpPort : ""));
                await Task.Delay(2500).ConfigureAwait(false);
                foreach (var inst in plan)
                {
                    var port = inst.TcpPort.ToString(CultureInfo.InvariantCulture);
                    MainV2.instance.BeginInvokeIfRequired(() => LinkAdd(new JObject { ["kind"] = "tcp", ["host"] = "127.0.0.1", ["port"] = port }));
                    await Task.Delay(300).ConfigureAwait(false);
                }

                await SimClean(plan).ConfigureAwait(false);
                SimSay("running", model.Label + " × " + plan.Count + " running" + (r.Speedup > 1 ? " at ×" + r.Speedup : "") +
                                  ". Vehicles appear in FLEET as their links open.");
            }
            catch (Exception ex)
            {
                log.Error("OpsGCS sim", ex);
                SimSay("error", "SIM failed: " + ex.Message);
            }
            finally
            {
                Interlocked.Exchange(ref _simBusy, 0);
            }
        }

        /// <summary>
        /// The simulator keeps its mission, fence and rally points in a file between runs, so a restart brought back
        /// zones that PLAN, which starts empty, did not show (17 Dec). Each vehicle gets them cleared and the fence
        /// switched off once its parameters are in. Its other parameters stay (the Wipe box resets those).
        /// </summary>
        private async Task SimClean(List<SimInstance> plan)
        {
            var cleared = new List<string>();
            foreach (var inst in plan)
            {
                var want = LinkSpec.MakeKey(Core.LinkKind.Tcp, null, "127.0.0.1", inst.TcpPort);
                MAVLinkInterface port = null;
                MAVState mav = null;
                // the link opens and the parameters load on their own; give a slow laptop time
                for (var i = 0; i < 120; i++)
                {
                    lock (_simLock)
                        if (_simProcs.All(t => t.Item1 != inst))
                            return;                                     // stopped meanwhile
                    port = OpenPorts().FirstOrDefault(p => IsOpen(p) && LinkKey(p.BaseStream) == want);
                    mav = port == null ? null : port.MAVlist.ToArray().FirstOrDefault(v => v != null && v.sysid == inst.SysId && VehicleTypes.Contains(v.aptype));
                    if (mav != null && mav.param.TotalReported > 0 && mav.param.Count >= mav.param.TotalReported)
                        break;
                    await Task.Delay(500).ConfigureAwait(false);
                }

                if (mav == null)
                {
                    SimSay(null, "#" + (inst.Index + 1) + " did not connect: what its last run left on it was not cleared");
                    continue;
                }

                for (var i = 0; _planBusy && i < 60; i++)
                    await Task.Delay(500).ConfigureAwait(false);
                _planBusy = true;                                       // no PLAN write between the clearing steps
                try
                {
                    SimSay("connecting", "Clearing the last run's mission and fence from #" + (inst.Index + 1));
                    uint sys = mav.sysid;
                    byte comp = mav.compid;
                    var types = new List<MAVLink.MAV_MISSION_TYPE> { MAVLink.MAV_MISSION_TYPE.MISSION };
                    if (SupportsFence(port, sys, comp))
                    {
                        types.Add(MAVLink.MAV_MISSION_TYPE.FENCE);
                        types.Add(MAVLink.MAV_MISSION_TYPE.RALLY);
                    }

                    foreach (var t in types)
                        await mav_mission.upload(port, sys, comp, t, new List<Locationwp>()).ConfigureAwait(false);
                    mav.wps.Clear();
                    mav.fencepoints.Clear();
                    mav.rallypoints.Clear();
                    await DisableFence(port, sys, comp).ConfigureAwait(false);
                    cleared.Add(sys + ":" + comp);
                }
                catch (Exception ex)
                {
                    log.Error("OpsGCS sim clean", ex);
                    SimSay(null, "#" + (inst.Index + 1) + ": the last run's mission and fence were not cleared (" + (ex.InnerException ?? ex).Message + ")");
                }
                finally
                {
                    _planBusy = false;
                }
            }

            if (cleared.Count > 0)
                PostPlan(new JObject { ["type"] = "planCleared", ["keys"] = new JArray(cleared) });
        }

        /// <summary>The model's default parameter file, from Mission Planner's own lookup (sim_vehicle.py / vehicleinfo.py).</summary>
        private async Task<string> SimDefaults(string key)
        {
            try
            {
                var sitl = _sitlForDefaults;
                var mi = sitl == null ? null : sitl.GetType().GetMethod("GetDefaultConfig", BindingFlags.Instance | BindingFlags.NonPublic);
                if (mi == null)
                    return null;
                var task = (Task<string>)mi.Invoke(sitl, new object[] { key });
                var done = await Task.WhenAny(task, Task.Delay(20000)).ConfigureAwait(false);
                if (done != task)
                {
                    SimSay(null, "Default parameters timed out; starting with the firmware defaults");
                    return null;
                }

                var path = task.Result;
                return string.IsNullOrEmpty(path) ? null : path;
            }
            catch (Exception ex)
            {
                SimSay(null, "No default parameters (" + ((ex.InnerException ?? ex).Message) + "); starting with the firmware defaults");
                return null;
            }
        }

        /// <summary>Closes the simulators' links and stops the processes.</summary>
        private void SimStop(bool say)
        {
            List<Tuple<SimInstance, Process>> procs;
            lock (_simLock)
            {
                procs = _simProcs.ToList();
                _simProcs.Clear();
            }

            if (procs.Count == 0)
            {
                if (say)
                    SimSay("idle", "No simulator running");
                return;
            }

            var ports = new HashSet<int>(procs.Select(t => t.Item1.TcpPort));
            MainV2.instance.BeginInvokeIfRequired(() =>
            {
                try
                {
                    foreach (var p in OpenPorts().Where(p => IsOpen(p)).ToList())
                    {
                        var key = LinkKey(p.BaseStream) ?? "";
                        if (ports.Any(n => key == LinkSpec.MakeKey(Core.LinkKind.Tcp, null, "127.0.0.1", n)))
                            LinkClose(LinkId(p));
                    }
                }
                catch (Exception ex)
                {
                    log.Info("OpsGCS sim stop links: " + ex.Message);
                }
            });

            Task.Run(async () =>
            {
                await Task.Delay(800).ConfigureAwait(false);
                foreach (var t in procs)
                {
                    try
                    {
                        if (!t.Item2.HasExited)
                            t.Item2.Kill();
                    }
                    catch
                    {
                        // already gone
                    }
                }
            });
            SimSay("idle", "Stopped " + procs.Count + " simulator" + (procs.Count > 1 ? "s" : ""));
        }

        private void SimKillAll()
        {
            lock (_simLock)
            {
                foreach (var t in _simProcs)
                {
                    try
                    {
                        if (!t.Item2.HasExited)
                            t.Item2.Kill();
                    }
                    catch
                    {
                        // already gone
                    }
                }

                _simProcs.Clear();
            }
        }
    }
}
