using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using MissionPlanner.Controls;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// FLY changes decided on 14 Dec:
    /// - fleet card drop-down: full health and vehicle data per vehicle ("det"), replacing the top strip;
    /// - LIVE DATA tab under the map: every CurrentState value of the selected vehicle, sent only while the tab is open;
    /// - endurance inputs for the page (battery capacity, mAh used, current, fleet profile);
    /// - automatic terrain escape: on a terrain WARNING, after a cancellable countdown, ORBIT on the clear side at the
    ///   radius the maximum bank allows, or HOLD when no such circle is clear.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private volatile bool _liveOn;
        private bool _camOn;   // CAM in the FLY map tools: camera field of view on (the only FOV drawn while on)
        private int _liveTick;

        private bool HandleFlyUxMessage(string type, JObject m)
        {
            switch (type)
            {
                case "liveData":
                    _liveOn = m.Value<bool?>("on") == true;
                    return true;

                case "pageAlert":
                {
                    // alerts the page works out itself (endurance along the route): logged like any other
                    var lvl = m.Value<int?>("level") ?? 1;
                    var text = ((string)m["text"] ?? "").Trim();
                    if (text.Length > 0 && text.Length < 300)
                        _alerts.Add(((string)m["veh"] ?? "GCS").Trim(), lvl >= 3 ? HealthLevel.Warning : lvl == 2 ? HealthLevel.Caution : HealthLevel.Ok, text);
                    return true;
                }

                case "terrEscapeCancel":
                {
                    TerrainState st;
                    var key = (string)m["key"];
                    if (key != null && _terrain.TryGetValue(key, out st) && st.EscapeAt.HasValue && !st.EscapeDone)
                    {
                        st.EscapeCancelled = true;
                        var row = FindRow(key);
                        _alerts.Add(row != null ? row.Name : key, HealthLevel.Caution, "Terrain escape cancelled by the operator; the warning stays");
                    }

                    return true;
                }
            }

            return false;
        }

        // ------------------------------------------------------------------ fleet card drop-down

        private static double? ParamOrNull(FleetRow r, params string[] names)
        {
            try
            {
                var p = r.Mav.param;
                if (p == null)
                    return null;
                foreach (var n in names)
                    if (p.ContainsKey(n))
                        return p[n].Value;
            }
            catch
            {
                // parameters still loading
            }

            return null;
        }

        /// <summary>Maximum bank angle, degrees: ROLL_LIMIT_DEG (or LIM_ROLL_CD), else 45.</summary>
        private static double MaxBankDeg(FleetRow r)
        {
            var d = ParamOrNull(r, "ROLL_LIMIT_DEG");
            if (!d.HasValue)
            {
                var cd = ParamOrNull(r, "LIM_ROLL_CD");
                if (cd.HasValue)
                    d = cd.Value / 100.0;
            }

            var cls = FlightActions.Classify(r.Mav.cs.firmware.ToString());
            if (!d.HasValue && cls == VehicleClass.Copter)
                d = (ParamOrNull(r, "ANGLE_MAX") ?? 3000) / 100.0;
            return Math.Max(10, Math.Min(70, d ?? 45));
        }

        private void DetailJson(FleetRow r, JObject vj)
        {
            var s = r.Snapshot;
            if (s == null || !s.Connected)
                return;
            var cs = r.Mav.cs;
            var d = new JObject();
            try
            {
                d["battA"] = Math.Round(cs.current, 1);
                d["battUsed"] = Math.Round(cs.battery_usedmah);
                var cap = ParamOrNull(r, "BATT_CAPACITY");
                if (cap.HasValue && cap.Value > 0)
                    d["battCap"] = Math.Round(cap.Value);
                d["sats"] = cs.satcount;
                d["hdop"] = Math.Round(cs.gpshdop, 1);
                d["fix"] = cs.gpsstatus;
                d["vibe"] = new JArray(Math.Round(cs.vibex, 1), Math.Round(cs.vibey, 1), Math.Round(cs.vibez, 1));
                d["clip"] = new JArray(cs.vibeclip0, cs.vibeclip1, cs.vibeclip2);
                d["ekf"] = new JObject
                {
                    ["vel"] = Math.Round(cs.ekfvelv, 2), ["posH"] = Math.Round(cs.ekfposhor, 2), ["posV"] = Math.Round(cs.ekfposvert, 2),
                    ["comp"] = Math.Round(cs.ekfcompv, 2), ["terr"] = Math.Round(cs.ekfteralt, 2)
                };
                d["rssi"] = cs.rxrssi;
                d["prearm"] = cs.prearmstatus;
                var age = (DateTime.UtcNow - r.Mav.lastvalidpacket).TotalSeconds;
                if (age >= 0 && age < 86400)
                    d["linkAge"] = Math.Round(age, 1);
                d["maxBank"] = Math.Round(MaxBankDeg(r));
                var cruise = ParamOrNull(r, "AIRSPEED_CRUISE");
                if (!cruise.HasValue)
                {
                    var cm = ParamOrNull(r, "TRIM_ARSPD_CM", "WPNAV_SPEED");
                    if (cm.HasValue)
                        cruise = cm.Value / 100.0;
                }

                if (!cruise.HasValue)
                    cruise = ParamOrNull(r, "CRUISE_SPEED", "WP_SPEED");
                if (cruise.HasValue && cruise.Value > 0)
                    d["cruise"] = Math.Round(cruise.Value, 1);
                d["battReserve"] = ParamOrNull(r, "BATT_LOW_MAH") ?? 0;
            }
            catch (Exception ex)
            {
                log.Debug("OpsGCS vehicle detail", ex);
            }

            vj["det"] = d;
        }

        // ------------------------------------------------------------------ LIVE DATA tab

        private static PropertyInfo[] _csProps;

        private void LiveJson(JObject st, FleetRow active)
        {
            if (!_liveOn || active == null || (_liveTick++ & 1) == 1)
                return;   // 2 Hz while the tab is open, nothing otherwise
            if (_csProps == null)
                _csProps = active.Mav.cs.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance)
                    .Where(p => p.CanRead && p.GetIndexParameters().Length == 0 &&
                                (p.PropertyType.IsPrimitive || p.PropertyType == typeof(string) || p.PropertyType.IsEnum || p.PropertyType == typeof(DateTime)))
                    .OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase).ToArray();
            var items = new JArray();
            foreach (var p in _csProps)
            {
                try
                {
                    var v = p.GetValue(active.Mav.cs, null);
                    string t;
                    if (v is double || v is float)
                        t = Convert.ToDouble(v).ToString("0.###", CultureInfo.InvariantCulture);
                    else if (v is DateTime)
                        t = ((DateTime)v).ToString("HH:mm:ss", CultureInfo.InvariantCulture);
                    else
                        t = Convert.ToString(v, CultureInfo.InvariantCulture);
                    items.Add(new JArray(p.Name, t ?? ""));
                }
                catch
                {
                    // a getter that needs data not received yet
                }
            }

            st["live"] = new JObject { ["key"] = active.Mav.sysid + ":" + active.Mav.compid, ["name"] = active.Name, ["items"] = items };
        }

        // ------------------------------------------------------------------ automatic terrain escape

        private void EscapeOnLevel(string name, TerrainState st, TerrainLevel before, TerrainLevel lvl)
        {
            if (lvl == TerrainLevel.Warning && before < TerrainLevel.Warning && _cfg.Terrain.EscapeFor(st.Sysid))
            {
                st.EscapeAt = DateTime.UtcNow.AddSeconds(_cfg.Terrain.EscapeDelaySec);
                st.EscapeCancelled = false;
                st.EscapeDone = false;
                MainV2.instance.BeginInvokeIfRequired(() => _alerts.Add(name, HealthLevel.Warning,
                    "TERRAIN ESCAPE in " + Math.Round(_cfg.Terrain.EscapeDelaySec) + " s (ORBIT or HOLD). Cancel in FLY to keep control"));
            }
            else if (lvl < TerrainLevel.Warning)
            {
                st.EscapeAt = null;
                st.EscapeCancelled = false;
                st.EscapeDone = false;
            }
        }

        private void EscapeTick(FleetRow r, TerrainState st, JObject tw)
        {
            if (!st.EscapeAt.HasValue || tw == null)
                return;
            var left = (st.EscapeAt.Value - DateTime.UtcNow).TotalSeconds;
            tw["escape"] = new JObject
            {
                ["in"] = Math.Max(0, Math.Round(left, 1)),
                ["cancelled"] = st.EscapeCancelled,
                ["done"] = st.EscapeDone
            };
            if (left > 0 || st.EscapeCancelled || st.EscapeDone || st.Level != TerrainLevel.Warning)
                return;
            st.EscapeDone = true;
            var key = r.Mav.sysid + ":" + r.Mav.compid;
            var s = r.Snapshot;
            if (s == null || !s.HasPosition)
                return;
            var cls = FlightActions.Classify(r.Mav.cs.firmware.ToString());
            var hover = cls == VehicleClass.Copter || (cls == VehicleClass.Plane && (s.Mode ?? "").StartsWith("Q", StringComparison.OrdinalIgnoreCase));
            var course = r.Mav.cs.groundspeed > 2 ? r.Mav.cs.groundcourse : s.Heading;
            var speed = Math.Max(s.GroundSpeedMs, s.AirspeedMs);
            var bank = MaxBankDeg(r);
            var clr = _cfg.Terrain.ClearanceM;
            Task.Run(() =>
            {
                try
                {
                    double clat = 0, clon = 0, rad = 0;
                    var orbit = !hover && TerrainEscape.Circle(s.Lat, s.Lon, s.AltAmsl, course, speed, bank, clr, TerrainOrNull, out clat, out clon, out rad);
                    if (orbit)
                    {
                        _alerts.Add(r.Name, HealthLevel.Warning, string.Format(CultureInfo.InvariantCulture,
                            "TERRAIN ESCAPE: ORBIT r {0:0} m (max bank {1:0}°) on the clear side", rad, bank));
                        MainV2.instance.BeginInvokeIfRequired(() => SendVerb("orbit", new List<string> { key },
                            new JObject { ["lat"] = clat, ["lon"] = clon, ["value"] = rad }));
                    }
                    else
                    {
                        var mode = cls == VehicleClass.Copter ? "BRAKE" : hover ? "QLOITER" : "LOITER";
                        _alerts.Add(r.Name, HealthLevel.Warning, "TERRAIN ESCAPE: HOLD (" + mode + ")" +
                            (hover ? "" : ": no circle at max bank " + Math.Round(bank) + "° is clear of terrain. CLIMB NOW"));
                        r.Port.setMode((byte)r.Mav.sysid, r.Mav.compid, mode);
                        if (mode == "BRAKE")
                        {
                            System.Threading.Thread.Sleep(1500);
                            r.Port.setMode((byte)r.Mav.sysid, r.Mav.compid, "LOITER");
                        }
                    }
                }
                catch (Exception ex)
                {
                    _alerts.Add(r.Name, HealthLevel.Warning, "TERRAIN ESCAPE failed: " + ex.Message + ". Take control");
                }
            });
        }
    }
}
