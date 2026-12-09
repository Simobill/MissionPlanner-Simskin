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
                    ["clearance"] = _cfg.Terrain.ClearanceM
                },
                ["link"] = new JObject { ["gcsId"] = (int)MAVLinkInterface.gcssysid, ["rates"] = rates },
                ["map"] = new JObject
                {
                    ["mode"] = GMap.NET.GMaps.Instance.Mode.ToString(),
                    ["modes"] = new JArray(Enum.GetNames(typeof(GMap.NET.AccessMode)))
                },
                ["files"] = new JObject { ["prefs"] = System.IO.Path.Combine(Settings.GetUserDataDirectory(), OpsPrefs.FileName) }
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
                if (section != "map" && _role != OpsRole.Engineer)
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
                        AirborneM = _cfg.Terrain.AirborneM
                    });
                    _cfg.Terrain = t;
                    why = OpsPrefs.Save(_cfg, Settings.GetUserDataDirectory());
                    done = t.Enabled ? "Terrain warning: " + Math.Round(t.LookaheadSec) + " s look-ahead, warning at " + Math.Round(t.WarnSec) + " s, clearance " + Math.Round(t.ClearanceM) + " m"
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
