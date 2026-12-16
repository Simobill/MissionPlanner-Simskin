using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using MissionPlanner.ArduPilot;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// FLEET screen: role profiles and vehicle-to-role bindings from fleet.json (Documents\Mission Planner\OpsGCS).
    /// The file is watched, so edits made outside the GCS show up within a second. A bound vehicle takes its role's
    /// callsign as its name everywhere, and its camera footprint uses the role's sensor field of view.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private FleetRegistry _fleet;
        private FileSystemWatcher _fleetWatch;
        private DateTime _fleetSelfWrite = DateTime.MinValue;
        private volatile bool _fleetReloadPending;

        private FleetRegistry Fleet()
        {
            if (_fleet != null)
                return _fleet;
            _fleet = new FleetRegistry(Path.Combine(Settings.GetUserDataDirectory(), "OpsGCS", FleetRegistry.FileName));
            _fleet.Load();
            try
            {
                _fleetWatch = new FileSystemWatcher(Path.GetDirectoryName(_fleet.Path), FleetRegistry.FileName)
                {
                    NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size
                };
                FileSystemEventHandler h = (s, e) => FleetChangedOutside();
                _fleetWatch.Changed += h;
                _fleetWatch.Created += h;
                _fleetWatch.Renamed += (s, e) => FleetChangedOutside();
                _fleetWatch.EnableRaisingEvents = true;
            }
            catch
            {
                // no watching (network folder etc.): RELOAD on the FLEET screen still works
            }

            return _fleet;
        }

        private void FleetChangedOutside()
        {
            if ((DateTime.UtcNow - _fleetSelfWrite).TotalSeconds < 1.5 || _fleetReloadPending)
                return; // our own save, or one reload already queued
            _fleetReloadPending = true;
            // editors write in bursts; read once it settles
            System.Threading.Tasks.Task.Delay(600).ContinueWith(_ => MainV2.instance.BeginInvokeIfRequired(() =>
            {
                _fleetReloadPending = false;
                _fleet.Load();
                PostFleet(_fleet.LoadError == null ? "fleet.json changed outside: reloaded" : null);
            }));
        }

        /// <summary>The name a vehicle goes by: its fleet callsign when bound, else type-sysid.</summary>
        private string FleetName(MAVState mav, string fallback)
        {
            try
            {
                return Fleet().CallsignOf((int)mav.sysid) ?? fallback;
            }
            catch
            {
                return fallback;
            }
        }

        private void AddFleetFields(JObject v, int sysid)
        {
            var b = Fleet().BindingOf(sysid);
            var role = b == null ? null : Fleet().Role(b.Role);
            if (role == null)
                return;
            v["fleetRole"] = b.Role;
            v["roleName"] = (string)role["name"];
            v["roleTag"] = (string)role["role"] ?? "";
            // endurance inputs (decision 14 Dec): FLY falls back on these without BATT_CAPACITY, PLAN uses them
            var perf = new JObject();
            foreach (var n in new[] { "cruiseMs", "enduranceMin", "reservePct", "ceilingM", "linkRangeKm" })
                if (role[n] != null && (role[n].Type == JTokenType.Float || role[n].Type == JTokenType.Integer))
                    perf[n] = role[n].Value<double>();
            if (perf.Count > 0)
                v["perf"] = perf;
            var cam = Fleet().SurveyCameraOf(sysid);
            if (cam != null)
                v["surveyCam"] = cam;
        }

        private bool HandleFleetMessage(string type, JObject m)
        {
            switch (type)
            {
                case "fleetGet":
                    PostFleet(null);
                    return true;

                case "fleetReload":
                    Fleet().Load();
                    PostFleet(Fleet().LoadError == null ? "Reloaded " + FleetRegistry.FileName : null);
                    return true;

                case "fleetBind":
                case "fleetUnbind":
                {
                    var sys = m.Value<int?>("sysid") ?? 0;
                    string why;
                    if (type == "fleetBind")
                        why = Fleet().Bind(sys, (string)m["role"], (string)m["callsign"]);
                    else
                        why = Fleet().Unbind(sys) ? null : "vehicle " + sys + " had no role";
                    if (why == null)
                    {
                        _fleetSelfWrite = DateTime.UtcNow;
                        why = Fleet().Save();
                    }

                    CameraInvalidate(); // footprint FOV may have changed
                    var role = type == "fleetBind" ? Fleet().Role((string)m["role"]) : null;
                    PostFleet(why != null ? null
                        : type == "fleetBind" ? "Vehicle " + sys + " → " + (string)role["name"] + " as " + (Fleet().CallsignOf(sys) ?? "SYS " + sys)
                        : "Vehicle " + sys + " released from its role", why);
                    return true;
                }

                case "fleetCamera":
                    // the survey camera a bound vehicle carries, kept with its binding
                    if (Fleet().SetSurveyCamera(m.Value<int?>("sysid") ?? 0, (string)m["camera"]))
                    {
                        _fleetSelfWrite = DateTime.UtcNow;
                        var err = Fleet().Save();
                        if (err != null)
                            PostFleet(null, "camera not saved: " + err);
                    }

                    return true;

                case "fleetOpen":
                    try
                    {
                        Fleet();
                        if (m.Value<bool?>("folder") == true)
                            Process.Start("explorer.exe", "/select,\"" + _fleet.Path + "\"");
                        else
                            Process.Start("notepad.exe", "\"" + _fleet.Path + "\"");
                    }
                    catch (Exception ex)
                    {
                        PostFleet(null, "could not open " + _fleet.Path + ": " + ex.Message);
                    }

                    return true;
            }

            return false;
        }

        private void PostFleet(string done, string why = null)
        {
            var f = Fleet();
            var veh = new JArray();
            foreach (var r in BuildRows())
            {
                var b = f.BindingOf((int)r.Mav.sysid);
                veh.Add(new JObject
                {
                    ["key"] = r.Mav.sysid + ":" + r.Mav.compid, ["sysid"] = r.Mav.sysid, ["name"] = r.Name,
                    ["type"] = ShortType(r.Mav.aptype), ["firmware"] = r.Mav.cs.firmware.ToString(), ["link"] = LinkName(r.Port),
                    ["connected"] = r.Snapshot != null && r.Snapshot.Connected, ["role"] = b == null ? null : b.Role,
                    ["callsign"] = b == null ? "" : b.Callsign ?? ""
                });
            }

            _web.Post(new JObject
            {
                ["type"] = "fleetData", ["path"] = f.Path, ["error"] = f.LoadError, ["roles"] = f.Roles,
                ["bindings"] = new JArray(f.Bindings.Select(b => new JObject
                {
                    ["sysid"] = b.SysId, ["role"] = b.Role, ["callsign"] = b.Callsign ?? "", ["name"] = f.CallsignOf(b.SysId)
                })),
                ["vehicles"] = veh, ["done"] = done, ["why"] = why
            });
        }
    }
}
