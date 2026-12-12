using System;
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
            if (why == null && (act == FlightActions.Goto || act == FlightActions.Orbit || act == FlightActions.Roi))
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

            if (act == FlightActions.Orbit)
            {
                var vLat = row.Snapshot.Lat;
                var vLon = row.Snapshot.Lon;
                var alt = double.IsNaN(orbitAlt) ? row.Snapshot.AltM : orbitAlt;
                Task.Run(() => RunOrbit(key, name, what, port, mav, cls, lat, lon, value, alt, vLat, vLon, camOnCentre));
                return true;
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
