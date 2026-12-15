using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.Services;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.Controls;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// FLY watches that need terrain: the terrain proximity / ground impact warning for every vehicle, and the
    /// camera footprint of the selected vehicle while its camera is on a ground point.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        // ------------------------------------------------------------------ terrain warning

        private class TerrainState
        {
            public TerrainLevel Level;
            public TerrainVerdict Last;
            public double? Agl;   // height above SRTM ground at the last check (armed aircraft only)
            public DateTime LastAirborne = DateTime.MinValue;
            public int ImpactTicks;

            // automatic escape (decision 14 Dec): countdown from the WARNING, cancel from FLY
            public DateTime? EscapeAt;
            public bool EscapeCancelled, EscapeDone;
            public int Sysid;
        }

        private readonly ConcurrentDictionary<string, TerrainState> _terrain = new ConcurrentDictionary<string, TerrainState>();
        private volatile bool _terrainBusy;
        private DateTime _terrainNext = DateTime.MinValue;

        /// <summary>Called on every state tick; runs the terrain checks in the background every 2 s.</summary>
        private void TerrainObserve(List<FleetRow> rows)
        {
            if (_terrainBusy || DateTime.UtcNow < _terrainNext || !_cfg.Terrain.Enabled)
                return;
            _terrainNext = DateTime.UtcNow.AddSeconds(2);
            var list = new List<KeyValuePair<string, TerrainWarning.Input>>();
            var names = new Dictionary<string, string>();
            foreach (var r in rows)
            {
                var s = r.Snapshot;
                if (s == null || !s.Connected || !s.HasPosition)
                    continue;
                var key = r.Mav.sysid + ":" + r.Mav.compid;
                var cls = FlightActions.Classify(r.Mav.cs.firmware.ToString());
                var mode = s.Mode ?? "";
                var course = r.Mav.cs.groundspeed > 2 ? r.Mav.cs.groundcourse : s.Heading;
                list.Add(new KeyValuePair<string, TerrainWarning.Input>(key, new TerrainWarning.Input
                {
                    Armed = s.Armed, Lat = s.Lat, Lon = s.Lon, AltAmsl = s.AltAmsl, CourseDeg = course,
                    GroundSpeedMs = s.GroundSpeedMs, ClimbMs = s.ClimbMs, Mode = mode,
                    GroundVehicle = cls == VehicleClass.Rover,
                    CanHover = cls == VehicleClass.Copter || (cls == VehicleClass.Plane && mode.StartsWith("Q", StringComparison.OrdinalIgnoreCase))
                }));
                names[key] = r.Name;
                _terrain.GetOrAdd(key, _ => new TerrainState()).Sysid = (int)r.Mav.sysid;
            }

            foreach (var k in _terrain.Keys.ToList())
            {
                if (!names.ContainsKey(k))
                {
                    TerrainState gone;
                    _terrain.TryRemove(k, out gone);
                }
            }

            if (list.Count == 0)
                return;
            _terrainBusy = true;
            var cfg = _cfg.Terrain;
            Task.Run(() =>
            {
                try
                {
                    foreach (var kv in list)
                    {
                        var st = _terrain.GetOrAdd(kv.Key, _ => new TerrainState());
                        kv.Value.WasAirborne = (DateTime.UtcNow - st.LastAirborne).TotalSeconds < 60;
                        var v = TerrainWarning.Evaluate(kv.Value, cfg, Terrain);
                        st.Agl = kv.Value.Armed ? v.AglM : null;
                        if (v.AglM.HasValue && v.AglM.Value >= cfg.AirborneM && kv.Value.Armed)
                            st.LastAirborne = DateTime.UtcNow;
                        TerrainAlert(names[kv.Key], st, v);
                    }
                }
                catch (Exception ex)
                {
                    log.Debug("OpsGCS terrain checks", ex);
                }
                finally
                {
                    _terrainBusy = false;
                }
            });
        }

        /// <summary>Alerts when the level rises; a note when a warning clears. A possible impact must hold for two checks (4 s).</summary>
        private void TerrainAlert(string name, TerrainState st, TerrainVerdict v)
        {
            var lvl = v.Level;
            if (lvl == TerrainLevel.Impact)
            {
                st.ImpactTicks++;
                if (st.ImpactTicks < 2)
                    lvl = st.Level; // not yet: keep what was shown
            }
            else
            {
                st.ImpactTicks = 0;
            }

            var before = st.Level;
            st.Level = lvl;
            st.Last = lvl == v.Level ? v : st.Last;
            EscapeOnLevel(name, st, before, lvl);
            if (lvl > before && lvl != TerrainLevel.None)
            {
                var text = v.Text;
                var h = lvl == TerrainLevel.Caution ? HealthLevel.Caution : HealthLevel.Warning;
                MainV2.instance.BeginInvokeIfRequired(() => _alerts.Add(name, h, text));
            }
            else if (lvl == TerrainLevel.None && before >= TerrainLevel.Warning)
            {
                MainV2.instance.BeginInvokeIfRequired(() => _alerts.Add(name, HealthLevel.Ok, "Terrain: clear"));
            }
        }

        private void TerrainJson(FleetRow r, JObject vj)
        {
            bool gl;
            if (_gimLock.TryGetValue(r.Mav.sysid + ":" + r.Mav.compid, out gl))
                vj["gimLock"] = gl;   // the ACTIONS gimbal toggle shows what was last commanded
            TerrainState st;
            if (!_terrain.TryGetValue(r.Mav.sysid + ":" + r.Mav.compid, out st))
                return;
            if (st.Agl.HasValue)
                vj["agl"] = Math.Round(st.Agl.Value);   // MAP LAYERS threat reach can follow the live height
            if (st.Level == TerrainLevel.None || st.Last == null)
                return;
            vj["terrWarn"] = new JObject   // "terrain" carries the terrain-follow parameters
            {
                ["lvl"] = st.Level == TerrainLevel.Caution ? "caution" : st.Level == TerrainLevel.Impact ? "impact" : "warning",
                ["text"] = st.Last.Text,
                ["agl"] = st.Last.AglM.HasValue ? Math.Round(st.Last.AglM.Value) : (double?)null
            };
            EscapeTick(r, st, (JObject)vj["terrWarn"]);
        }

        // ------------------------------------------------------------------ camera footprint

        private class CamPoint
        {
            public double Lat, Lon;
            public string Name;
            public bool Auto; // from the gimbal attitude, not a camera point
        }

        private readonly ConcurrentDictionary<string, CamPoint> _camPoints = new ConcurrentDictionary<string, CamPoint>();
        private bool _camAuto; // CAM on: draw the camera view even without a camera point (from the gimbal / nose)
        private DateTime _camNext = DateTime.MinValue;

        /// <summary>One vehicle's camera footprint (15 Dec: CAM draws one per selected vehicle).</summary>
        private class CamView
        {
            public string Sig;
            public double Lat = double.NaN, Lon, Alt;
            public volatile bool Busy;
            public JObject Json;   // the drawn footprint, null while there is none
        }

        private readonly ConcurrentDictionary<string, CamView> _camViews = new ConcurrentDictionary<string, CamView>();
        private HashSet<string> _camKeys = new HashSet<string>();   // the FLY selection (web: layers.camKeys)
        private JObject _camJson;
        private bool _camDirty;
        private int _camVer;

        /// <summary>The camera was pointed at a ground point (CAMERA, or ORBIT with the camera on the centre).</summary>
        private void CameraPointSet(string key, double lat, double lon, string name)
        {
            _camPoints[key] = new CamPoint { Lat = lat, Lon = lon, Name = name };
            _camNext = DateTime.MinValue;
        }

        private void CameraPointClear(string key)
        {
            CamPoint gone;
            _camPoints.TryRemove(key, out gone);
            _camNext = DateTime.MinValue;
        }

        /// <summary>Recompute every footprint on the next tick (FOV or role changed).</summary>
        private void CameraInvalidate()
        {
            foreach (var cv in _camViews.Values)
                cv.Sig = null;
            _camNext = DateTime.MinValue;
        }

        private static string RowKey(FleetRow r)
        {
            return r.Mav.sysid + ":" + r.Mav.compid;
        }

        /// <summary>
        /// Called on every state tick. While CAM is on, recompute the camera footprint of each selected vehicle (the
        /// focused one when fewer than two are selected) when it or its camera point moved.
        /// </summary>
        private void CameraObserve(List<FleetRow> rows)
        {
            // the camera field of view shows only while CAM (FLY map tools) is on, and then it is the only FOV drawn
            if (!_camOn)
            {
                CameraClearOverlay();
                return;
            }

            if (DateTime.UtcNow < _camNext)
                return;
            _camNext = DateTime.UtcNow.AddSeconds(1.5);

            var chosen = rows.Where(r => _camKeys.Contains(RowKey(r))).ToList();
            if (chosen.Count < 2)
                chosen = rows.Where(r => r.Active).ToList();
            var want = new HashSet<string>(chosen.Select(RowKey));

            // vehicles that left the selection lose their footprint
            foreach (var k in _camViews.Keys.ToList())
            {
                if (want.Contains(k))
                    continue;
                CamView gone;
                if (_camViews.TryRemove(k, out gone) && gone.Json != null)
                    CameraPublish();
            }

            var notes = new List<string>();
            foreach (var row in chosen)
                notes.Add(CameraObserveOne(row));
            if (chosen.Count == 0)
                notes.Add("select a vehicle");
            _vsStatus = "Camera view · " + string.Join(" · ", notes.Where(n => n != null));
        }

        /// <summary>One vehicle: start a footprint computation if needed. Returns its line for the layers status.</summary>
        private string CameraObserveOne(FleetRow row)
        {
            var key = RowKey(row);
            var cv = _camViews.GetOrAdd(key, _ => new CamView());
            var s = row.Snapshot;
            if (s == null || !s.HasPosition)
            {
                CameraDrop(cv);
                return row.Name + ": no position";
            }

            CamPoint p;
            if (!_camPoints.TryGetValue(key, out p))
            {
                // no camera point: follow the gimbal. Its reported attitude (pitch, yaw relative to the nose) where it
                // reports one, else the nose direction at the default pitch.
                if (s.AltM < 2)
                {
                    CameraDrop(cv);
                    return row.Name + ": on the ground, drawn once it flies";
                }

                var pitch = (double)row.Mav.cs.campointa;
                var yawRel = (double)row.Mav.cs.campointc;
                var reported = Math.Abs(pitch) > 0.01 || Math.Abs(yawRel) > 0.01;
                if (!reported)
                {
                    pitch = CameraView.DefaultPitchDeg;
                    yawRel = 0;
                }

                var yaw = ((s.Heading + yawRel) % 360 + 360) % 360;
                // rounded so small wobbles do not recompute the overlay every tick
                yaw = Math.Round(yaw / 5) * 5;
                pitch = Math.Round(pitch / 5) * 5;
                double bl, bn;
                var below = Terrain(s.Lat, s.Lon) ?? (s.AltAmsl - s.AltM);
                CameraView.Boresight(s.Lat, s.Lon, s.AltAmsl, below, yaw, pitch, _cfg.Camera.MaxRangeM, out bl, out bn);
                p = new CamPoint { Lat = bl, Lon = bn, Name = (reported ? "gimbal " : "nose, assumed ") + Math.Round(yaw) + "°, " + Math.Round(pitch) + "°", Auto = true };
            }

            var note = row.Name + " " + (p.Auto ? p.Name : "on " + (p.Name ?? "the camera point"));
            if (cv.Busy)
                return note;
            // a vehicle bound to a FLEET role uses that role's sensor field of view
            var cfg = _cfg.Camera;
            var roleFov = Fleet().CameraFovOf((int)row.Mav.sysid);
            if (roleFov.HasValue)
                cfg = new CameraConfig { FovDeg = roleFov.Value, SpecsEntered = true, MaxRangeM = cfg.MaxRangeM, RecomputeMoveM = cfg.RecomputeMoveM };
            var sig = key + "|" + p.Lat.ToString("R") + "|" + p.Lon.ToString("R") + "|" + cfg.FovDeg.ToString("R");
            var moved = double.IsNaN(cv.Lat) || Viewshed.DistanceM(cv.Lat, cv.Lon, s.Lat, s.Lon) > cfg.RecomputeMoveM ||
                        Math.Abs(cv.Alt - s.AltAmsl) > cfg.RecomputeMoveM / 2;
            if (sig == cv.Sig && !moved)
                return note;
            cv.Sig = sig;
            cv.Lat = s.Lat;
            cv.Lon = s.Lon;
            cv.Alt = s.AltAmsl;
            double oLat = s.Lat, oLon = s.Lon, oAlt = s.AltAmsl;
            var refr = _cfg.Viewshed.SensorRefractionK;
            var name = row.Name;
            cv.Busy = true;
            Task.Run(() =>
            {
                try
                {
                    var g = Terrain(p.Lat, p.Lon) ?? 0;
                    var r = CameraView.Compute(oLat, oLon, oAlt, p.Lat, p.Lon, g, cfg.FovDeg, cfg.MaxRangeM, refr, Terrain);
                    string b64;
                    using (var bmp = ViewshedService.Render(r, Color.FromArgb(110, 0xC6, 0xF4, 0x32)))
                    using (var ms = new MemoryStream())
                    {
                        bmp.Save(ms, ImageFormat.Png);
                        b64 = Convert.ToBase64String(ms.ToArray());
                    }

                    MainV2.instance.BeginInvokeIfRequired(() =>
                    {
                        CamView now;
                        if (!_camOn || !_camViews.TryGetValue(key, out now) || now != cv || cv.Sig != sig)
                            return; // superseded, or no longer selected
                        cv.Json = new JObject
                        {
                            ["key"] = key, ["veh"] = name, ["png"] = b64,
                            ["bounds"] = new JObject { ["n"] = r.North, ["s"] = r.South, ["e"] = r.East, ["w"] = r.West },
                            ["fov"] = cfg.FovDeg, ["specs"] = cfg.SpecsEntered, ["lat"] = p.Lat, ["lon"] = p.Lon, ["name"] = p.Name, ["auto"] = p.Auto,
                            ["visible"] = r.Visible, ["masked"] = r.Masked
                        };
                        CameraPublish();
                    });
                }
                catch (Exception ex)
                {
                    log.Debug("OpsGCS camera footprint", ex);
                }
                finally
                {
                    cv.Busy = false;
                }
            });
            return note;
        }

        private void CameraDrop(CamView cv)
        {
            cv.Sig = null;
            cv.Lat = double.NaN;
            if (cv.Json == null)
                return;
            cv.Json = null;
            CameraPublish();
        }

        /// <summary>State push: { ver, views: [ one footprint per vehicle ] }.</summary>
        private void CameraPublish()
        {
            _camVer++;
            _camJson = new JObject
            {
                ["ver"] = _camVer,
                ["views"] = new JArray(_camViews.Values.Where(v => v.Json != null).Select(v => v.Json))
            };
            _camDirty = true;
        }

        private void CameraClearOverlay()
        {
            var had = _camViews.Values.Any(v => v.Json != null);
            _camViews.Clear();
            if (had || (_camJson != null && _camJson["views"] is JArray a && a.Count > 0))
                CameraPublish();
        }
    }
}
