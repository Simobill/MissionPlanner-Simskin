using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Phase 4: one verb to several vehicles. GO TO spreads them round the point, RETURN goes GUIDED to home at
    /// stacked altitudes and switches each to RTL on arrival, START is staggered. Interim rules until swarming moves
    /// to onboard Lua scripts; the numbers come from PREFERENCES · SEVERAL VEHICLES.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private double _multiSpacingM = 100, _multiStepM = 15, _multiStartSec = 60;

        private class ReturnLeg
        {
            public double Lat, Lon, Alt;
            public DateTime Since;
        }

        private readonly ConcurrentDictionary<string, ReturnLeg> _returnLegs = new ConcurrentDictionary<string, ReturnLeg>();
        private readonly ConcurrentDictionary<string, DateTime> _pendingStart = new ConcurrentDictionary<string, DateTime>();

        private bool HandleMultiMessage(string type, JObject m)
        {
            switch (type)
            {
                case "multiPrefs":
                    _multiSpacingM = Math.Max(20, Math.Min(2000, m.Value<double?>("spacing") ?? 100));
                    _multiStepM = Math.Max(5, Math.Min(200, m.Value<double?>("step") ?? 15));
                    _multiStartSec = Math.Max(0, Math.Min(900, m.Value<double?>("startSec") ?? 60));
                    return true;
                case "verbCancel":
                {
                    var key = (string)m["key"] ?? "";
                    DateTime d;
                    ReturnLeg l;
                    var a = _pendingStart.TryRemove(key, out d);
                    var b = _returnLegs.TryRemove(key, out l);
                    if (a || b)
                        _alerts.Add(NameOf(key), HealthLevel.Caution, a ? "Pending START cancelled" : "Stacked return: RTL switch-over cancelled (stays GUIDED)");
                    return true;
                }
            }

            return false;
        }

        private string NameOf(string key)
        {
            var r = FindRow(key);
            return r != null ? r.Name : key;
        }

        /// <summary>
        /// Per-vehicle arguments for a verb sent to several vehicles, or null to send the same to all.
        /// index = the vehicle's place among those the verb goes to (fleet order).
        /// </summary>
        private JObject MultiArgs(string verb, FleetRow row, int index, int count, JObject a, out string note)
        {
            note = null;
            if (count < 2)
                return null;
            var s = row.Snapshot;
            switch (verb)
            {
                case "goto":
                {
                    if (a["lat"] == null || a["lon"] == null)
                        return null;
                    var slots = MultiPlan.SpreadSlots(a.Value<double>("lat"), a.Value<double>("lon"), count, _multiSpacingM);
                    var o = (JObject)a.DeepClone();
                    o["lat"] = slots[index][0];
                    o["lon"] = slots[index][1];
                    if (o["value"] == null)
                        o["value"] = Math.Round(s.AltM);
                    note = "slot " + (index + 1) + "/" + count + " on a " + Math.Round(MultiPlan.RingRadius(count, _multiSpacingM)) + " m ring";
                    return o;
                }
            }

            return null;
        }

        /// <summary>
        /// Stacked RETURN for one of several air vehicles: GUIDED to home at base + index × step; StateTick switches it
        /// to RTL on arrival. Returns false (and why) when it cannot be done this way.
        /// </summary>
        private bool StackedReturn(FleetRow row, int index, out string what)
        {
            what = null;
            var s = row.Snapshot;
            var cls = FlightActions.Classify(row.Mav.cs.firmware.ToString());
            if (cls == VehicleClass.Rover || !s.HasHome || !s.HasPosition)
                return false;
            var key = row.Mav.sysid + ":" + row.Mav.compid;
            var settings = FlightSettings(row);
            var baseAlt = settings != null && settings[FlightActions.RtlAlt] != null ? settings.Value<double>(FlightActions.RtlAlt) : Math.Round(s.AltM);
            if (baseAlt < 15)
                baseAlt = Math.Max(30, Math.Round(s.AltM));
            var alt = MultiPlan.StackAlt(baseAlt, index, _multiStepM);
            string note;
            var clr = _cfg.Terrain != null ? _cfg.Terrain.ClearanceM : 30;
            var block = GotoMask.PathCheck(TerrainOrNull, s.Lat, s.Lon, s.HomeLat, s.HomeLon, s.HomeAltAmsl + alt, clr, 0, out note);
            if (block != null)
            {
                what = "stacked return blocked (" + block + "): plain RTL";
                return false;
            }

            _returnLegs[key] = new ReturnLeg { Lat = s.HomeLat, Lon = s.HomeLon, Alt = alt, Since = DateTime.UtcNow };
            var msg = new JObject { ["type"] = "action", ["key"] = key, ["act"] = FlightActions.Goto, ["lat"] = s.HomeLat, ["lon"] = s.HomeLon, ["value"] = alt };
            HandleActionMessage("action", msg);
            Track(key, "goto", "RETURN " + Math.Round(alt) + " m", null);
            what = "GUIDED to home at " + Math.Round(alt) + " m, then RTL";
            return true;
        }

        /// <summary>Each state post: switch stacked returns to RTL on arrival, fire due staggered STARTs, add "pending".</summary>
        private void MultiTick(FleetRow r, JObject vj)
        {
            var key = r.Mav.sysid + ":" + r.Mav.compid;
            var s = r.Snapshot;
            ReturnLeg leg;
            if (_returnLegs.TryGetValue(key, out leg) && s != null && s.Connected)
            {
                var mode = (s.Mode ?? "").ToUpperInvariant();
                var d = Viewshed.DistanceM(s.Lat, s.Lon, leg.Lat, leg.Lon);
                var arrive = Math.Max(40, s.GroundSpeedMs * 4);
                if (mode == "GUIDED" && d <= arrive)
                {
                    _returnLegs.TryRemove(key, out leg);
                    SendMode(r.Port, r.Mav, r.Name, "RTL");
                }
                else if (mode != "GUIDED" && (DateTime.UtcNow - leg.Since).TotalSeconds > 10)
                {
                    _returnLegs.TryRemove(key, out leg); // someone changed mode: the stacked leg is over
                }
                else
                {
                    vj["pending"] = new JObject { ["text"] = "RETURN at " + Math.Round(leg.Alt) + " m · RTL in " + Math.Round(d) + " m", ["cancel"] = true };
                }
            }

            DateTime due;
            if (_pendingStart.TryGetValue(key, out due))
            {
                var left = (due - DateTime.UtcNow).TotalSeconds;
                if (left <= 0)
                {
                    _pendingStart.TryRemove(key, out due);
                    SendVerb("start", new List<string> { key }, new JObject());
                }
                else
                {
                    vj["pending"] = new JObject { ["text"] = "START in " + TimeSpan.FromSeconds(Math.Ceiling(left)).ToString(@"m\:ss"), ["cancel"] = true };
                }
            }
        }
    }
}
