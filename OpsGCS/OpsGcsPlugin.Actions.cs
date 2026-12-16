using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Web ACTIONS panel: arm/disarm, takeoff, mission start, set WP, speed, altitude, and the
    /// engineer-only reboot and baro calibration. The page asks for a hold-to-confirm first; the
    /// host re-checks every rule (FlightActions) and sends only to the vehicle the page named.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private bool HandleActionMessage(string type, JObject m)
        {
            if (type == "paramSet")
            {
                HandleParamSet(m);
                return true;
            }

            if (type == "targets")
            {
                PostTargets((string)m["key"]);
                return true;
            }

            if (type != "action")
                return false;

            var key = (string)m["key"];
            var act = (string)m["act"] ?? "";
            var value = m["value"] != null && m["value"].Type != JTokenType.Null ? m.Value<double>("value") : 0;
            var force = m.Value<bool?>("force") == true;

            var tLat = m.Value<double?>("lat") ?? double.NaN;
            var tLon = m.Value<double?>("lon") ?? double.NaN;
            var row = FindRow(key);
            var ctx = ActionContextFor(row);
            var why = FlightActions.Check(act, ref value, force, ctx);
            if (why == null && (act == FlightActions.Goto || act == FlightActions.Orbit || act == FlightActions.Roi || act == FlightActions.LandAt))
                why = FlightActions.CheckGoto(tLat, tLon, row.Snapshot.Lat, row.Snapshot.Lon);
            var camOnCentre = m.Value<bool?>("cam") != false;
            var camName = (string)m["name"];
            var orbitAlt = m.Value<double?>("alt") ?? double.NaN;
            var name = row != null ? row.Name : key;
            var what = FlightActions.Describe(act, value) + (force ? " (FORCE)" : "");
            if (why != null)
            {
                _alerts.Add(name ?? "GCS", HealthLevel.Caution, what + " not sent: " + why);
                PostActionResult(key, act, false, why);
                return true;
            }

            log.Info("OpsGCS action " + what + " -> " + key + (_role == OpsRole.Engineer ? " (engineer)" : ""));
            _alerts.Add(name, HealthLevel.Unknown, "Sent " + what);
            var port = row.Port;
            var sysid = row.Mav.sysid;
            var compid = row.Mav.compid;
            var cls = ctx.Class;
            var lat = row.Snapshot.Lat;
            var lon = row.Snapshot.Lon;
            var mav = row.Mav;
            if (act == FlightActions.Goto || act == FlightActions.Roi || act == FlightActions.Orbit)
            {
                lat = tLat;
                lon = tLon;
            }

            if (act == FlightActions.LandAt)
            {
                var la = row.Snapshot.AltM;
                Task.Run(() => RunLandAt(key, name, port, mav, cls, tLat, tLon, la));
                return true;
            }

            if (act == FlightActions.Land)
            {
                var emergency = m.Value<bool?>("emergency") == true;
                Task.Run(() => RunLand(key, name, port, mav, cls, emergency));
                return true;
            }

            if (act == FlightActions.Orbit)
            {
                var vLat = row.Snapshot.Lat;
                var vLon = row.Snapshot.Lon;
                var alt = double.IsNaN(orbitAlt) ? row.Snapshot.AltM : orbitAlt;
                Task.Run(() => RunOrbit(key, name, what, port, mav, cls, lat, lon, value, alt, vLat, vLon, camOnCentre));
                return true;
            }

            if (act == FlightActions.OrbitRadius)
            {
                double gone;
                _orbitRadOrig.TryRemove(key, out gone); // set by hand: this is the radius from now on
            }

            Task.Run(() =>
            {
                string fail = null;
                try
                {
                    var ok = act == FlightActions.Roi ? SendRoi(port, mav, lat, lon)
                        : act == FlightActions.RoiNone ? port.doCommand((byte)mav.sysid, mav.compid, MAVLink.MAV_CMD.DO_SET_ROI_NONE, 0, 0, 0, 0, 0, 0, 0)
                        : act == FlightActions.OrbitRadius || act == FlightActions.RtlAlt
                        ? SendSetting(port, mav, cls, act, value, out fail)
                        : act == FlightActions.GimbalLock || act == FlightActions.GimbalFollow
                            ? SendGimbal(key, port, mav, act == FlightActions.GimbalLock, out fail)
                            : SendAction(port, sysid, compid, cls, act, value, force, lat, lon);
                    if (!ok && fail == null)
                        fail = "rejected by the vehicle (see MESSAGES / the vehicle's STATUSTEXT for why)";
                }
                catch (Exception ex)
                {
                    log.Error("OpsGCS action " + act, ex);
                    fail = ex.Message;
                }

                if (fail == null && act == FlightActions.Goto)
                    NoteGotoTarget(key, lat, lon, value);
                if (fail == null && act == FlightActions.Roi)
                    CameraPointSet(key, lat, lon, camName);
                if (fail == null && act == FlightActions.RoiNone)
                    CameraPointClear(key);
                if (fail == null)
                    _alerts.Add(name, HealthLevel.Ok, what + " accepted");
                else
                    _alerts.Add(name, HealthLevel.Warning, what + " failed: " + fail);
                MainV2.instance.BeginInvokeIfRequired(() => PostActionResult(key, act, fail == null, fail));
            });
            return true;
        }

        /// <summary>One-click parameter fix from a PLAN check (whitelisted, engineer only); answered with paramResult.</summary>
        private void HandleParamSet(JObject m)
        {
            var key = (string)m["key"];
            var name = (string)m["name"];
            var value = m["value"] != null && m["value"].Type != JTokenType.Null ? m.Value<double>("value") : double.NaN;
            var row = FindRow(key);
            var why = FlightActions.CheckParam(name, value, _role == OpsRole.Engineer, row != null && row.Snapshot != null && row.Snapshot.Connected);
            var who = row != null ? row.Name : key;
            if (why != null)
            {
                _alerts.Add(who ?? "GCS", HealthLevel.Caution, "Set " + name + " not sent: " + why);
                PostParamResult(key, name, false, why);
                return;
            }

            var port = row.Port;
            var sysid = row.Mav.sysid;
            var compid = row.Mav.compid;
            log.Info("OpsGCS param " + name + "=" + value + " -> " + key);
            Task.Run(() =>
            {
                string fail = null;
                try
                {
                    if (!port.setParam(sysid, compid, name, value))
                        fail = "the vehicle did not confirm";
                }
                catch (Exception ex)
                {
                    fail = ex.Message;
                }

                _alerts.Add(who, fail == null ? HealthLevel.Ok : HealthLevel.Warning,
                    name + " = " + value + (fail == null ? " set" : " failed: " + fail));
                MainV2.instance.BeginInvokeIfRequired(() => PostParamResult(key, name, fail == null, fail));
            });
        }

        private void PostParamResult(string key, string name, bool ok, string why)
        {
            if (_web == null || !_web.Ready)
                return;
            _web.Post(new JObject { ["type"] = "paramResult", ["key"] = key, ["name"] = name, ["ok"] = ok, ["why"] = why });
        }

        /// <summary>
        /// Zone objects (threats, units, no-fly zones: their centre) within the sensor range (SensorRangeM, as the
        /// viewshed) of the vehicle, nearest first, each with terrain line of sight from the vehicle to the point.
        /// For the ORBIT / CAMERA target menu. Answered with targetsData.
        /// </summary>
        private void PostTargets(string key)
        {
            var row = FindRow(key);
            if (row == null || row.Snapshot == null)
                return;
            var s = row.Snapshot;
            var range = _cfg.Viewshed.SensorRangeM;
            Task.Run(() =>
            {
                var items = new JArray();
                try
                {
                    foreach (var z in Zones.Zones())
                    {
                        double lat = z.Lat, lon = z.Lon;
                        if (!z.IsCircle && z.Points.Count >= 3)
                        {
                            lat = z.Points.Average(p => p[0]);
                            lon = z.Points.Average(p => p[1]);
                        }

                        var d = FlightActions.DistanceM(s.Lat, s.Lon, lat, lon);
                        if (d > range)
                            continue;
                        var g = Terrain(lat, lon);
                        bool? los = null;
                        if (g.HasValue)
                            los = LineOfSight.Check(lat, lon, g.Value + 2, s.Lat, s.Lon, s.AltAmsl, Terrain, 0, false, 40, 160).State == LosState.Clear;
                        items.Add(new JObject
                        {
                            ["id"] = z.Id, ["name"] = z.Name ?? z.Kind, ["kind"] = z.Kind, ["lat"] = Math.Round(lat, 7), ["lon"] = Math.Round(lon, 7),
                            ["ground"] = g.HasValue ? Math.Round(g.Value, 1) : (double?)null, ["distM"] = Math.Round(d),
                            ["los"] = los, ["reachM"] = Math.Max(z.Kind == ZoneKind.Threat ? z.Radius : 0, z.AirRange),
                            ["identity"] = z.Identity
                        });
                    }
                }
                catch (Exception ex)
                {
                    log.Info("OpsGCS targets: " + ex.Message);
                }

                var sorted = new JArray(items.OrderBy(i => (double)i["distM"]));
                MainV2.instance.BeginInvokeIfRequired(() =>
                {
                    if (_web != null && _web.Ready)
                        _web.Post(new JObject { ["type"] = "targetsData", ["key"] = key, ["rangeM"] = range, ["items"] = sorted });
                });
            });
        }

        private ActionContext ActionContextFor(FleetRow row)
        {
            if (row == null || row.Snapshot == null)
                return new ActionContext { Connected = false, Engineer = _role == OpsRole.Engineer };

            var s = row.Snapshot;
            var cls = FlightActions.Classify(row.Mav.cs.firmware.ToString());
            return new ActionContext
            {
                Class = cls,
                Connected = s.Connected,
                Armed = s.Armed,
                InAir = FlightActions.LooksAirborne(s.Armed, s.AltM, s.GroundSpeedMs, cls),
                Mode = s.Mode ?? "",
                MissionCount = s.MissionCount,
                MavType = (int)row.Mav.aptype,
                Engineer = _role == OpsRole.Engineer
            };
        }

        /// <summary>Runs off the UI thread; true when the vehicle acknowledged.</summary>
        private static bool SendAction(MAVLinkInterface port, uint sysid, byte compid, VehicleClass cls, string act,
            double value, bool force, double lat, double lon)
        {
            switch (act)
            {
                case FlightActions.Arm:
                    return port.doARM(sysid, compid, true, force);

                case FlightActions.Disarm:
                    return port.doARM(sysid, compid, false, force);

                case FlightActions.Takeoff:
                    // as Mission Planner's map menu: GUIDED, then NAV_TAKEOFF with the altitude in param 7
                    port.setMode(sysid, compid, "GUIDED");
                    return port.doCommand(sysid, compid, MAVLink.MAV_CMD.TAKEOFF, 0, 0, 0, 0, 0, 0, (float)value);

                case FlightActions.MissionStart:
                    return port.doCommand(sysid, compid, MAVLink.MAV_CMD.MISSION_START, 0, 0, 0, 0, 0, 0, 0);

                case FlightActions.SetWp:
                    return port.setWPCurrent(sysid, compid, (ushort)value);

                case FlightActions.Speed:
                    return port.doCommand(sysid, compid, MAVLink.MAV_CMD.DO_CHANGE_SPEED,
                        FlightActions.SpeedType(cls), (float)value, -1, 0, 0, 0, 0);

                case FlightActions.Alt:
                    if (cls == VehicleClass.Plane)
                    {
                        // MISSION_ITEM with current=3: plane changes only the target altitude
                        port.setNewWPAlt(sysid, compid, new Locationwp { alt = (float)value });
                    }
                    else
                    {
                        // copter ignores current=3; re-target GUIDED at the present position and new altitude
                        if (lat == 0 && lon == 0)
                            throw new Exception("no position");
                        port.setGuidedModeWP(sysid, compid, new Locationwp { lat = lat, lng = lon, alt = (float)value }, false);
                    }

                    return true;

                case FlightActions.Goto:
                    // GUIDED to the clicked point (Mission Planner's "Fly to here"); rovers drive there at ground level
                    port.setGuidedModeWP(sysid, compid, new Locationwp { id = (ushort)MAVLink.MAV_CMD.WAYPOINT, lat = lat, lng = lon, alt = cls == VehicleClass.Rover ? 0 : (float)value }, true);
                    return true;

                case FlightActions.Reboot:
                    return port.doCommand(sysid, compid, MAVLink.MAV_CMD.PREFLIGHT_REBOOT_SHUTDOWN, 1, 0, 0, 0, 0, 0, 0);

                case FlightActions.CalBaro:
                    return port.doCommand(sysid, compid, MAVLink.MAV_CMD.PREFLIGHT_CALIBRATION, 0, 0, 1, 0, 0, 0, 0);
            }

            return false;
        }

        /// <summary>
        /// Orbit radius and return altitude are parameters: the first of FlightActions.SettingParams the vehicle has,
        /// converted to that parameter's unit (Mission Planner's metadata). Plane WP_LOITER_RAD keeps its sign
        /// (negative = anticlockwise).
        /// </summary>
        private static bool SendSetting(MAVLinkInterface port, MAVState mav, VehicleClass cls, string act, double metres, out string fail)
        {
            fail = null;
            var names = FlightActions.SettingParams(act, cls);
            var name = names.FirstOrDefault(n => mav.param.ContainsKey(n));
            if (name == null)
            {
                fail = names.Length == 0 ? "not available on this vehicle" : "vehicle has no " + string.Join(" or ", names) + " (parameters not loaded yet?)";
                return false;
            }

            var units = ParameterMetaDataRepository.GetParameterMetaData(name, ParameterMetaDataConstants.Units, mav.cs.firmware.ToString());
            var v = FlightActions.ToParamUnits(metres, units, name);
            if (name == "WP_LOITER_RAD" && mav.param[name].Value < 0)
                v = -v;
            log.Info("OpsGCS setting " + name + " = " + v + " (" + units + ")");
            return port.setParam((byte)mav.sysid, mav.compid, name, v);
        }

        /// <summary>Camera at a ground point: DO_SET_ROI_LOCATION as COMMAND_INT, absolute frame, height from SRTM (0 if not loaded).</summary>
        private static bool SendRoi(MAVLinkInterface port, MAVState mav, double lat, double lon)
        {
            var g = Terrain(lat, lon) ?? 0;
            return port.doCommandInt((byte)mav.sysid, mav.compid, MAVLink.MAV_CMD.DO_SET_ROI_LOCATION, 0, 0, 0, 0,
                (int)Math.Round(lat * 1e7), (int)Math.Round(lon * 1e7), (float)g, true, null, MAVLink.MAV_FRAME.GLOBAL);
        }

        /// <summary>
        /// Orbit a ground point with the camera on it (optional).
        /// Plane: orbit radius into WP_LOITER_RAD (sign kept), then GUIDED to the centre: a plane circles its guided
        /// point at that radius. Copter: CIRCLE centres CIRCLE_RADIUS ahead of the nose, so GUIDED to the circle's
        /// edge on our side, face the centre (CONDITION_YAW), set CIRCLE_RADIUS, then CIRCLE. Driven from here, so a
        /// link loss mid-way leaves the copter holding at the edge point in GUIDED.
        /// </summary>
        private void RunOrbit(string key, string name, string what, MAVLinkInterface port, MAVState mav, VehicleClass cls,
            double cLat, double cLon, double radius, double alt, double vLat, double vLon, bool cam)
        {
            string fail = null;
            var sysid = (byte)mav.sysid;
            var compid = mav.compid;
            try
            {
                if (cam && !SendRoi(port, mav, cLat, cLon))
                    _alerts.Add(name, HealthLevel.Caution, "Camera on centre not accepted (no gimbal?)");
                else if (cam)
                    CameraPointSet(key, cLat, cLon, null);

                string why;
                if (cls == VehicleClass.Plane)
                {
                    // WP_LOITER_RAD also sizes LOITER (the hold) and the RTL circle: remember it, put back when the orbit ends
                    if (mav.param.ContainsKey("WP_LOITER_RAD") && !_orbitRadOrig.ContainsKey(key))
                        _orbitRadOrig[key] = mav.param["WP_LOITER_RAD"].Value;
                    _orbitSentAt[key] = DateTime.UtcNow;
                    if (!SendSetting(port, mav, cls, FlightActions.OrbitRadius, radius, out why))
                        throw new Exception("orbit radius not set: " + why);
                    port.setGuidedModeWP(sysid, compid, new Locationwp { id = (ushort)MAVLink.MAV_CMD.WAYPOINT, lat = cLat, lng = cLon, alt = (float)alt }, true);
                }
                else
                {
                    double eLat, eLon, yaw;
                    FlightActions.CopterOrbitEntry(cLat, cLon, vLat, vLon, radius, out eLat, out eLon, out yaw);
                    port.setGuidedModeWP(sysid, compid, new Locationwp { id = (ushort)MAVLink.MAV_CMD.WAYPOINT, lat = eLat, lng = eLon, alt = (float)alt }, true);
                    _alerts.Add(name, HealthLevel.Unknown, "Orbit: going to the circle edge (" + Math.Round(FlightActions.DistanceM(vLat, vLon, eLat, eLon)) + " m)");
                    var t0 = DateTime.UtcNow;
                    while (true)
                    {
                        Thread.Sleep(500);
                        var d = FlightActions.DistanceM(mav.cs.lat, mav.cs.lng, eLat, eLon);
                        if (d < 4)
                            break;
                        if (!string.Equals(mav.cs.mode, "Guided", StringComparison.OrdinalIgnoreCase))
                            throw new Exception("mode changed to " + mav.cs.mode + " on the way; orbit abandoned");
                        if ((DateTime.UtcNow - t0).TotalSeconds > 300)
                            throw new Exception("edge point not reached in 5 min");
                    }

                    // CONDITION_YAW: target heading, 30 deg/s, shortest way, absolute
                    port.doCommand(sysid, compid, MAVLink.MAV_CMD.CONDITION_YAW, (float)yaw, 30, 0, 0, 0, 0, 0);
                    Thread.Sleep(3000);
                    if (!SendSetting(port, mav, cls, FlightActions.OrbitRadius, radius, out why))
                        throw new Exception("orbit radius not set: " + why);
                    port.setMode(sysid, compid, "CIRCLE");
                    Thread.Sleep(1500);
                    if (!string.Equals(mav.cs.mode, "Circle", StringComparison.OrdinalIgnoreCase))
                        throw new Exception("CIRCLE mode not entered (now " + mav.cs.mode + ")");
                    if (cam)
                        SendRoi(port, mav, cLat, cLon);
                }
            }
            catch (Exception ex)
            {
                fail = (ex.InnerException ?? ex).Message;
            }

            _alerts.Add(name, fail == null ? HealthLevel.Ok : HealthLevel.Warning, what + (fail == null ? " under way" : " failed: " + fail));
            MainV2.instance.BeginInvokeIfRequired(() => PostActionResult(key, FlightActions.Orbit, fail == null, fail));
        }

        private readonly ConcurrentDictionary<string, double> _orbitRadOrig = new ConcurrentDictionary<string, double>();
        private readonly ConcurrentDictionary<string, DateTime> _orbitSentAt = new ConcurrentDictionary<string, DateTime>();

        /// <summary>
        /// Per state tick: a plane's ORBIT changed WP_LOITER_RAD; once it leaves GUIDED (the orbit ended: HOLD, RETURN,
        /// MISSION, a failsafe) the radius it had before goes back, so the hold and the RTL circle are not the orbit's.
        /// </summary>
        private void OrbitRadiusTick(FleetRow r)
        {
            var key = r.Mav.sysid + ":" + r.Mav.compid;
            double orig;
            DateTime at;
            if (!_orbitRadOrig.TryGetValue(key, out orig) || !_orbitSentAt.TryGetValue(key, out at))
                return;
            if ((DateTime.UtcNow - at).TotalSeconds < 6 || r.Snapshot == null || !r.Snapshot.Connected)
                return;
            if (string.Equals((r.Snapshot.Mode ?? "").Trim(), "GUIDED", StringComparison.OrdinalIgnoreCase))
                return;
            _orbitRadOrig.TryRemove(key, out orig);
            var port = r.Port;
            var mav = r.Mav;
            var name = r.Name;
            Task.Run(() =>
            {
                try
                {
                    var ok = port.setParam((byte)mav.sysid, mav.compid, "WP_LOITER_RAD", orig);
                    _alerts.Add(name, ok ? HealthLevel.Unknown : HealthLevel.Caution,
                        ok ? "Orbit ended: loiter radius back to " + Math.Abs(Math.Round(orig)) + " m (WP_LOITER_RAD)" : "Orbit ended: loiter radius not put back (WP_LOITER_RAD " + orig + ")");
                }
                catch (Exception ex)
                {
                    log.Debug("OpsGCS orbit radius restore", ex);
                }
            });
        }

        /// <summary>
        /// LAND HERE: the landing each aircraft type can do (FlightActions.LandHow). A fixed-wing plane with no approach in
        /// its mission gets the landing block at home added and flown (InjectLanding, terrain-checked); when that cannot be
        /// done, LAND ALL tries AUTOLAND (Plane 4.6+), else RTL, and says it cannot land itself; LAND HERE is refused.
        /// QuadPlane without LOITER to QLAND (older firmware) uses QLAND.
        /// </summary>
        private void RunLand(string key, string name, MAVLinkInterface port, MAVState mav, VehicleClass cls, bool emergency = false)
        {
            string fail = null, did = null;
            var how = FlightActions.LandHow(cls, (int)mav.aptype);
            var modes = new List<string>();
            try
            {
                modes = MissionPlanner.ArduPilot.Common.getModesList(mav.cs.firmware).Select(x => x.Value).ToList();
            }
            catch
            {
                // no list: names as they are
            }

            Func<string, bool> enter = m =>
            {
                port.setMode((byte)mav.sysid, mav.compid, m);
                Thread.Sleep(2000);
                Func<string, string> n = x => new string((x ?? "").ToUpperInvariant().Where(char.IsLetterOrDigit).ToArray());
                return n(mav.cs.mode) == n(m);
            };
            try
            {
                string injected = null, notInjected = null;
                if (how == "DO_LAND_START")
                {
                    if (port.doCommand((byte)mav.sysid, mav.compid, MAVLink.MAV_CMD.DO_LAND_START, 0, 0, 0, 0, 0, 0, 0))
                        did = "joins the landing approach in its mission";
                    // no approach in its mission: add the landing block at home (terrain-checked) and fly it
                    else if ((injected = InjectLanding(port, mav, out notInjected)) != null &&
                             port.doCommand((byte)mav.sysid, mav.compid, MAVLink.MAV_CMD.DO_LAND_START, 0, 0, 0, 0, 0, 0, 0))
                    {
                        did = injected + ", flying it";
                        _alerts.Add(name, HealthLevel.Caution, "LAND: no approach in the mission of " + name + ": " + injected);
                    }
                    else if (emergency)
                    {
                        var al = FlightActions.FindMode(modes, "AUTOLAND");
                        if (al != null && enter(al))
                            did = "AUTOLAND: lands at home along its take-off direction";
                        else if (enter(FlightActions.FindMode(modes, "RTL") ?? "RTL"))
                        {
                            did = "RTL: no landing approach in its mission, so it circles home; land it by hand";
                            _alerts.Add(name, HealthLevel.Warning, "LAND ALL: " + name + " cannot land by itself (no DO_LAND_START approach). It returns and circles home");
                        }
                        else
                            fail = "no landing approach, and RTL not entered";
                        if (notInjected != null)
                            _alerts.Add(name, HealthLevel.Warning, "LAND ALL: landing block for " + name + " not added: " + notInjected);
                    }
                    else
                        fail = "a fixed-wing plane lands only along a landing approach, this mission has none" +
                               (injected != null ? ", and the added block was not taken" : notInjected != null ? ", and the landing block could not be added (" + notInjected + ")" : "") +
                               ". ORBIT and land it by hand, or add a landing in PLAN and write it";
                }
                else if (how == "LOITER2QLAND")
                {
                    var m = FlightActions.FindMode(modes, "LOITER2QLAND");
                    if (m != null && enter(m))
                        did = "circles down to Q_RTL_ALT, then lands vertically";
                    else if (enter(FlightActions.FindMode(modes, "QLAND") ?? "QLAND"))
                        did = "QLAND: lands vertically where it is";
                    else
                        fail = "LOITER to QLAND and QLAND not entered (now " + mav.cs.mode + "): is Q_ENABLE set?";
                }
                else if (how != null)
                {
                    if (enter(FlightActions.FindMode(modes, how) ?? how))
                        did = "lands straight down where it is";
                    else
                        fail = how + " not entered (now " + mav.cs.mode + ")";
                }
                else
                {
                    fail = "no landing for this vehicle type";
                }
            }
            catch (Exception ex)
            {
                fail = (ex.InnerException ?? ex).Message;
            }

            if (fail == null)
                Track(key, "land", emergency ? "LAND ALL" : "LAND HERE", true, null);
            _alerts.Add(name, fail == null ? HealthLevel.Ok : HealthLevel.Warning,
                (emergency ? "LAND ALL: " : "LAND: ") + (fail == null ? did : "refused: " + fail));
            MainV2.instance.BeginInvokeIfRequired(() => PostActionResult(key, FlightActions.Land, fail == null, fail));
        }

        /// <summary>
        /// LAND AT a point: GUIDED there at the present height, then land over it. Copter: LAND on arrival (within
        /// 5 m). QuadPlane: within the loiter radius + 50 m, LOITER to QLAND, which circles down over the point to
        /// Q_RTL_ALT and lands vertically at the centre. Driven from here: leaving GUIDED on the way (RC, failsafe,
        /// another command) abandons it, and a lost link leaves it circling / holding the point in GUIDED.
        /// </summary>
        private void RunLandAt(string key, string name, MAVLinkInterface port, MAVState mav, VehicleClass cls, double lat, double lon, double altM)
        {
            string fail = null;
            var sysid = (byte)mav.sysid;
            var compid = mav.compid;
            try
            {
                port.setGuidedModeWP(sysid, compid, new Locationwp { id = (ushort)MAVLink.MAV_CMD.WAYPOINT, lat = lat, lng = lon, alt = (float)Math.Max(cls == VehicleClass.Copter ? 10 : 40, altM) }, true);
                NoteGotoTarget(key, lat, lon, altM);
                var r = 5.0;
                if (cls == VehicleClass.Plane)
                {
                    double lr = 80;
                    if (mav.param.ContainsKey("WP_LOITER_RAD"))
                        lr = Math.Abs(mav.param["WP_LOITER_RAD"].Value);
                    r = lr + 50;
                }

                _alerts.Add(name, HealthLevel.Unknown, "LAND AT: going to the point (" + Math.Round(FlightActions.DistanceM(mav.cs.lat, mav.cs.lng, lat, lon)) + " m), lands on arrival");
                var t0 = DateTime.UtcNow;
                Thread.Sleep(2000);
                while (true)
                {
                    Thread.Sleep(500);
                    if (FlightActions.DistanceM(mav.cs.lat, mav.cs.lng, lat, lon) <= r)
                        break;
                    if (!string.Equals(mav.cs.mode, "Guided", StringComparison.OrdinalIgnoreCase))
                        throw new Exception("mode changed to " + mav.cs.mode + " on the way; LAND AT abandoned");
                    if ((DateTime.UtcNow - t0).TotalMinutes > 15)
                        throw new Exception("point not reached in 15 min; holding it in GUIDED");
                }

                var modes = MissionPlanner.ArduPilot.Common.getModesList(mav.cs.firmware).Select(x => x.Value).ToList();
                var m = cls == VehicleClass.Copter ? FlightActions.FindMode(modes, "LAND") ?? "LAND"
                    : FlightActions.FindMode(modes, "LOITER2QLAND") ?? FlightActions.FindMode(modes, "QLAND") ?? "QLAND";
                port.setMode(sysid, compid, m);
                Thread.Sleep(2000);
                Func<string, string> n = x => new string((x ?? "").ToUpperInvariant().Where(char.IsLetterOrDigit).ToArray());
                if (n(mav.cs.mode) != n(m))
                    throw new Exception(m + " not entered at the point (now " + mav.cs.mode + ")");
                Track(key, "land", "LAND AT", true, null);
            }
            catch (Exception ex)
            {
                fail = (ex.InnerException ?? ex).Message;
            }

            _alerts.Add(name, fail == null ? HealthLevel.Ok : HealthLevel.Warning, "LAND AT " + (fail == null ? "landing over the point" : "failed: " + fail));
            MainV2.instance.BeginInvokeIfRequired(() => PostActionResult(key, FlightActions.LandAt, fail == null, fail));
        }

        /// <summary>Gimbal heading lock per vehicle as last commanded from here (true lock, false follow).</summary>
        private readonly System.Collections.Concurrent.ConcurrentDictionary<string, bool> _gimLock =
            new System.Collections.Concurrent.ConcurrentDictionary<string, bool>();

        /// <summary>
        /// Gimbal heading lock ON: the camera holds its compass heading while the vehicle turns. OFF: the camera turns
        /// with the vehicle's nose. Keeps the present pitch and pointing. A camera point (ROI) holds the gimbal on a
        /// location and overrides both, so it is released first (DO_SET_ROI_NONE). Then DO_GIMBAL_MANAGER_PITCHYAW
        /// with or without the YAW_LOCK flag; a mount without the gimbal-manager command gets DO_MOUNT_CONTROL in
        /// MAVLink targeting, which can only turn with the vehicle.
        /// </summary>
        private bool SendGimbal(string key, MAVLinkInterface port, MAVState mav, bool yawLock, out string fail)
        {
            fail = null;
            var sys = (byte)mav.sysid;
            var comp = mav.compid;
            var pitch = mav.cs.campointa;
            var yawBody = mav.cs.campointc;
            CamPoint cp;
            if (_camPoints.TryGetValue(key, out cp))
            {
                port.doCommand(sys, comp, MAVLink.MAV_CMD.DO_SET_ROI_NONE, 0, 0, 0, 0, 0, 0, 0);
                CameraPointClear(key);
                // pointing at the old ROI is the place to start from
                yawBody = mav.cs.campointc;
                pitch = mav.cs.campointa;
            }

            var yaw = yawLock ? (float)(((mav.cs.yaw + yawBody) % 360 + 540) % 360 - 180) : yawBody;
            const float YawLockFlag = 16; // GIMBAL_MANAGER_FLAGS_YAW_LOCK
            if (port.doCommand(sys, comp, MAVLink.MAV_CMD.DO_GIMBAL_MANAGER_PITCHYAW, pitch, yaw, float.NaN, float.NaN, yawLock ? YawLockFlag : 0, 0, 0))
            {
                _gimLock[key] = yawLock;
                return true;
            }

            // older mounts: DO_MOUNT_CONTROL (pitch, roll, yaw in body frame; mode 2 = MAVLink targeting)
            if (port.doCommand(sys, comp, MAVLink.MAV_CMD.DO_MOUNT_CONTROL, pitch, 0, yawBody, 0, 0, 0, 2))
            {
                _gimLock[key] = false;
                if (yawLock)
                    fail = "this gimbal takes only body-frame commands: it now turns with the vehicle (heading lock not supported)";
                return fail == null;
            }

            fail = "rejected by the vehicle: no gimbal configured (MNT1_TYPE) or it does not accept MAVLink pointing";
            return false;
        }

        private void PostActionResult(string key, string act, bool ok, string why)
        {
            Track(key, VerbOfAction(act), (act ?? "").ToUpperInvariant(), ok, ok ? null : why);
            if (_web == null || !_web.Ready)
                return;
            _web.Post(new JObject { ["type"] = "actionResult", ["key"] = key, ["act"] = act, ["ok"] = ok, ["why"] = why });
        }
    }
}
