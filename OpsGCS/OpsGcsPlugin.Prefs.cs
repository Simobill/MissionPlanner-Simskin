using System;
using System.Linq;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// PREFERENCES screen, host side. The operator sees every setting; the host refuses changes to the engineer
    /// sections (camera, terrain warning, link and telemetry) unless the role is Engineer. Map cache mode is an
    /// operator setting (going offline is always safe).
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private static readonly string[] RateKeys = { "attitude", "position", "status", "rc", "sensors" };

        private static string RateSetting(string k)
        {
            switch (k)
            {
                case "attitude": return "CMB_rateattitude";
                case "position": return "CMB_rateposition";
                case "status": return "CMB_ratestatus";
                case "rc": return "CMB_raterc";
                default: return "CMB_ratesensors";
            }
        }

        private int RateNow(string k)
        {
            var s = Settings.Instance[RateSetting(k)];
            int v;
            if (s != null && int.TryParse(s.ToString(), out v))
                return v;
            var cs = MainV2.comPort.MAV.cs;
            switch (k)
            {
                case "attitude": return cs.rateattitude;
                case "position": return cs.rateposition;
                case "status": return cs.ratestatus;
                case "rc": return cs.raterc;
                default: return cs.ratesensors;
            }
        }

        private JObject PrefsJson()
        {
            var rates = new JObject();
            foreach (var k in RateKeys)
                rates[k] = RateNow(k);
            return new JObject
            {
                ["type"] = "prefsData",
                ["engineer"] = _role == OpsRole.Engineer,
                ["camera"] = new JObject { ["fov"] = _cfg.Camera.FovDeg, ["specs"] = _cfg.Camera.SpecsEntered, ["maxRange"] = _cfg.Camera.MaxRangeM },
                ["terrain"] = new JObject
                {
                    ["enabled"] = _cfg.Terrain.Enabled, ["lookahead"] = _cfg.Terrain.LookaheadSec, ["warn"] = _cfg.Terrain.WarnSec,
                    ["clearance"] = _cfg.Terrain.ClearanceM,
                    ["escape"] = _cfg.Terrain.EscapeSysids ?? "", ["escapeSec"] = _cfg.Terrain.EscapeDelaySec
                },
                ["link"] = new JObject { ["gcsId"] = (int)MAVLinkInterface.gcssysid, ["rates"] = rates },
                ["map"] = new JObject
                {
                    ["mode"] = GMap.NET.GMaps.Instance.Mode.ToString(),
                    ["modes"] = new JArray(Enum.GetNames(typeof(GMap.NET.AccessMode)))
                },
                ["traffic"] = new JObject
                {
                    ["enabled"] = MainV2.instance.EnableADSB,
                    ["server"] = Settings.Instance["adsbserver"] ?? "https://api.adsb.lol",
                    ["port"] = Settings.Instance["adsbport"] ?? "30003"
                },
                ["connect"] = new JObject
                {
                    ["loadWps"] = Settings.Instance.GetBoolean("loadwpsonconnect"),
                    ["paramsBg"] = Settings.Instance.GetBoolean("Params_BG"),
                    ["resetOnConnect"] = Settings.Instance.GetBoolean("CHK_resetapmonconnect"),
                    ["slow"] = Settings.Instance.GetBoolean("SlowMachine")
                },
                ["files"] = new JObject
                {
                    ["prefs"] = System.IO.Path.Combine(Settings.GetUserDataDirectory(), OpsPrefs.FileName),
                    ["logs"] = Settings.Instance.LogDir
                }
            };
        }

        /// <summary>True when the message was a preferences request.</summary>
        private bool HandlePrefsMessage(string type, JObject m)
        {
            if (type == "prefsGet")
            {
                _web.Post(PrefsJson());
                return true;
            }

            if (type != "prefsSet")
                return false;
            var section = (string)m["section"];
            var v = m["values"] as JObject ?? new JObject();
            string why = null, done = null;
            try
            {
                if (section == "openLogs")
                {
                    System.Diagnostics.Process.Start("explorer.exe", "\"" + Settings.Instance.LogDir + "\"");
                    done = "Opened the log folder";
                }
                else if (section != "map" && section != "traffic" && _role != OpsRole.Engineer)
                {
                    why = "engineer only: unlock with the engineer PIN first";
                }
                else if (section == "camera")
                {
                    var c = OpsPrefs.Clean(new CameraConfig
                    {
                        FovDeg = v.Value<double?>("fov") ?? _cfg.Camera.FovDeg,
                        SpecsEntered = v.Value<bool?>("specs") ?? _cfg.Camera.SpecsEntered,
                        MaxRangeM = v.Value<double?>("maxRange") ?? _cfg.Camera.MaxRangeM,
                        RecomputeMoveM = _cfg.Camera.RecomputeMoveM
                    });
                    _cfg.Camera = c;
                    _camNext = DateTime.MinValue;
                    _camSig = null; // redraw the footprint with the new figure
                    why = OpsPrefs.Save(_cfg, Settings.GetUserDataDirectory());
                    done = "Camera: " + Math.Round(c.FovDeg) + "° field of view" + (c.SpecsEntered ? "" : " (still marked default)");
                }
                else if (section == "terrain")
                {
                    var t = OpsPrefs.Clean(new TerrainWarnConfig
                    {
                        Enabled = v.Value<bool?>("enabled") ?? _cfg.Terrain.Enabled,
                        LookaheadSec = v.Value<double?>("lookahead") ?? _cfg.Terrain.LookaheadSec,
                        WarnSec = v.Value<double?>("warn") ?? _cfg.Terrain.WarnSec,
                        ClearanceM = v.Value<double?>("clearance") ?? _cfg.Terrain.ClearanceM,
                        GroundM = _cfg.Terrain.GroundM,
                        AirborneM = _cfg.Terrain.AirborneM,
                        EscapeSysids = (string)v["escape"] ?? _cfg.Terrain.EscapeSysids,
                        EscapeDelaySec = v.Value<double?>("escapeSec") ?? _cfg.Terrain.EscapeDelaySec
                    });
                    _cfg.Terrain = t;
                    why = OpsPrefs.Save(_cfg, Settings.GetUserDataDirectory());
                    done = t.Enabled ? "Terrain warning: " + Math.Round(t.LookaheadSec) + " s look-ahead, warning at " + Math.Round(t.WarnSec) + " s, clearance " + Math.Round(t.ClearanceM) + " m" +
                                       (t.EscapeSysids.Length > 0 ? "; automatic escape for " + (t.EscapeSysids == "*" ? "every vehicle" : "sysid " + t.EscapeSysids) + " after " + Math.Round(t.EscapeDelaySec) + " s" : "; no automatic escape")
                        : "Terrain warning off";
                }
                else if (section == "link")
                {
                    if (v["gcsId"] != null)
                    {
                        var id = OpsPrefs.CleanGcsId(v.Value<double>("gcsId"));
                        MAVLinkInterface.gcssysid = (uint)id;
                        Settings.Instance["gcsid"] = id.ToString();
                    }

                    var rates = v["rates"] as JObject;
                    if (rates != null)
                        ApplyRates(rates);
                    Settings.Instance.Save();
                    done = "Link: GCS id " + MAVLinkInterface.gcssysid + "; stream rates sent to every vehicle";
                }
                else if (section == "traffic")
                {
                    // ADS-B through Mission Planner's own client: a local receiver (host + port, SBS on 30003) or an
                    // http(s) API (online)
                    var on = v.Value<bool?>("enabled") ?? MainV2.instance.EnableADSB;
                    var server = ((string)v["server"] ?? Settings.Instance["adsbserver"] ?? "").Trim().TrimEnd('/');
                    if (server.Length > 0)
                        Settings.Instance["adsbserver"] = server;
                    var port = ((string)v["port"] ?? "").Trim();
                    int pn;
                    if (port.Length > 0 && int.TryParse(port, out pn) && pn > 0 && pn < 65536)
                        Settings.Instance["adsbport"] = pn.ToString();
                    Settings.Instance["enableadsb"] = on.ToString();
                    MainV2.instance.EnableADSB = false;   // restart with the new source
                    MainV2.instance.adsbPlanes.Clear();
                    if (on)
                        MainV2.instance.EnableADSB = true;
                    Settings.Instance.Save();
                    done = on ? "ADS-B traffic from " + Settings.Instance["adsbserver"] + (server.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? " (online)" : ":" + Settings.Instance["adsbport"]) : "ADS-B traffic off";
                }
                else if (section == "connect")
                {
                    foreach (var kv in new[] { new[] { "loadWps", "loadwpsonconnect" }, new[] { "paramsBg", "Params_BG" }, new[] { "resetOnConnect", "CHK_resetapmonconnect" }, new[] { "slow", "SlowMachine" } })
                    {
                        var b = v.Value<bool?>(kv[0]);
                        if (b.HasValue)
                            Settings.Instance[kv[1]] = b.Value.ToString();
                    }

                    Settings.Instance.Save();
                    done = "Connection options saved (slow computer applies at the next start)";
                }
                else if (section == "map")
                {
                    GMap.NET.AccessMode mode;
                    if (Enum.TryParse((string)v["mode"], out mode))
                    {
                        Settings.Instance["mapCache"] = mode.ToString();
                        GMap.NET.GMaps.Instance.Mode = mode;
                        Settings.Instance.Save();
                        done = "Map tiles: " + (mode == GMap.NET.AccessMode.CacheOnly ? "cache only (offline)" : mode == GMap.NET.AccessMode.ServerOnly ? "server only (no cache)" : "server and cache");
                    }
                    else
                        why = "unknown map mode";
                }
                else
                {
                    why = "unknown section";
                }
            }
            catch (Exception ex)
            {
                log.Error("OpsGCS prefs " + section, ex);
                why = ex.Message;
            }

            if (why == null)
                log.Info("OpsGCS prefs " + section + ": " + done);
            _web.Post(new JObject { ["type"] = "prefsResult", ["section"] = section, ["ok"] = why == null, ["text"] = why == null ? done : "Not saved: " + why });
            _web.Post(PrefsJson());
            return true;
        }

        /// <summary>ADS-B aircraft Mission Planner knows of (local receiver, API, or ADSB_VEHICLE from a vehicle), newest 300.</summary>
        private static JArray TrafficJson()
        {
            var arr = new JArray();
            try
            {
                var now = DateTime.Now;
                foreach (var kv in MainV2.instance.adsbPlanes.ToArray().OrderByDescending(p => p.Value.Time).Take(300))
                {
                    var p = kv.Value;
                    var age = (now - p.Time).TotalSeconds;
                    if (age > 60 || (p.Lat == 0 && p.Lng == 0))
                        continue;
                    arr.Add(new JObject
                    {
                        ["id"] = kv.Key, ["lat"] = p.Lat, ["lon"] = p.Lng, ["alt"] = Math.Round(p.Alt), ["hdg"] = Math.Round(p.Heading),
                        ["spd"] = Math.Round(p.Speed, 1), ["cs"] = (p.CallSign ?? "").Trim(), ["sq"] = p.Squawk, ["thr"] = (int)p.ThreatLevel,
                        ["age"] = Math.Round(age)
                    });
                }
            }
            catch (Exception ex)
            {
                log.Debug("OpsGCS traffic", ex);
            }

            return arr;
        }

        /// <summary>Stream rates (Hz) as Mission Planner's Planner page sets them, sent to every vehicle on every link.</summary>
        private void ApplyRates(JObject rates)
        {
            foreach (var k in RateKeys)
            {
                if (rates[k] == null || rates[k].Type == JTokenType.Null)
                    continue;
                var hz = OpsPrefs.CleanRate(rates.Value<double>(k));
                Settings.Instance[RateSetting(k)] = hz.ToString();
                foreach (var port in MainV2.Comports.ToList())
                {
                    foreach (var mav in port.MAVlist.ToList())
                    {
                        var cs = mav.cs;
                        try
                        {
                            switch (k)
                            {
                                case "attitude":
                                    cs.rateattitude = hz; CurrentState.rateattitudebackup = hz;
                                    port.requestDatastream(MAVLink.MAV_DATA_STREAM.EXTRA1, hz, (uint)mav.sysid, mav.compid);
                                    port.requestDatastream(MAVLink.MAV_DATA_STREAM.EXTRA2, hz, (uint)mav.sysid, mav.compid);
                                    break;
                                case "position":
                                    cs.rateposition = hz; CurrentState.ratepositionbackup = hz;
                                    port.requestDatastream(MAVLink.MAV_DATA_STREAM.POSITION, hz, (uint)mav.sysid, mav.compid);
                                    break;
                                case "status":
                                    cs.ratestatus = hz; CurrentState.ratestatusbackup = hz;
                                    port.requestDatastream(MAVLink.MAV_DATA_STREAM.EXTENDED_STATUS, hz, (uint)mav.sysid, mav.compid);
                                    break;
                                case "rc":
                                    cs.raterc = hz; CurrentState.ratercbackup = hz;
                                    port.requestDatastream(MAVLink.MAV_DATA_STREAM.RC_CHANNELS, hz, (uint)mav.sysid, mav.compid);
                                    break;
                                default:
                                    cs.ratesensors = hz; CurrentState.ratesensorsbackup = hz;
                                    port.requestDatastream(MAVLink.MAV_DATA_STREAM.EXTRA3, hz, (uint)mav.sysid, mav.compid);
                                    port.requestDatastream(MAVLink.MAV_DATA_STREAM.RAW_SENSORS, hz, (uint)mav.sysid, mav.compid);
                                    break;
                            }
                        }
                        catch (Exception ex)
                        {
                            log.Info("OpsGCS stream rate " + k + " to " + mav.sysid + ": " + ex.Message);
                        }
                    }
                }
            }
        }
    }
}
