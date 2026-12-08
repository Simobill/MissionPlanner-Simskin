using System;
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
            if (why == null && act == FlightActions.Goto)
                why = FlightActions.CheckGoto(tLat, tLon, row.Snapshot.Lat, row.Snapshot.Lon);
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
            if (act == FlightActions.Goto)
            {
                lat = tLat;
                lon = tLon;
            }

            Task.Run(() =>
            {
                string fail = null;
                try
                {
                    var ok = act == FlightActions.OrbitRadius || act == FlightActions.RtlAlt
                        ? SendSetting(port, mav, cls, act, value, out fail)
                        : act == FlightActions.GimbalLock || act == FlightActions.GimbalFollow
                            ? SendGimbal(port, mav, act == FlightActions.GimbalLock)
                            : SendAction(port, sysid, compid, cls, act, value, force, lat, lon);
                    if (!ok && fail == null)
                        fail = "rejected by the vehicle (see MESSAGES / the vehicle's STATUSTEXT for why)";
                }
                catch (Exception ex)
                {
                    log.Error("OpsGCS action " + act, ex);
                    fail = ex.Message;
                }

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

        /// <summary>
        /// Gimbal yaw LOCK (holds its earth-frame heading while the vehicle turns) or FOLLOW (turns with the
        /// vehicle), keeping the present pitch and pointing: DO_GIMBAL_MANAGER_PITCHYAW with the YAW_LOCK flag.
        /// </summary>
        private static bool SendGimbal(MAVLinkInterface port, MAVState mav, bool yawLock)
        {
            var pitch = mav.cs.campointa;
            var yawBody = mav.cs.campointc;
            var yaw = yawLock ? (float)(((mav.cs.yaw + yawBody) % 360 + 540) % 360 - 180) : yawBody;
            const float YawLockFlag = 16; // GIMBAL_MANAGER_FLAGS_YAW_LOCK
            return port.doCommand((byte)mav.sysid, mav.compid, MAVLink.MAV_CMD.DO_GIMBAL_MANAGER_PITCHYAW,
                pitch, yaw, float.NaN, float.NaN, yawLock ? YawLockFlag : 0, 0, 0);
        }

        private void PostActionResult(string key, string act, bool ok, string why)
        {
            if (_web == null || !_web.Ready)
                return;
            _web.Post(new JObject { ["type"] = "actionResult", ["key"] = key, ["act"] = act, ["ok"] = ok, ["why"] = why });
        }
    }
}
