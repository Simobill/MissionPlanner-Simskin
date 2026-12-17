using System;
using System.Globalization;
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
    /// PARAMETERS screen, host side (replaces Mission Planner's CONFIG under the same top bar). The operator reads;
    /// writes need the Engineer role, are checked against the documented range and options, and go only to the
    /// vehicle named in the request.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private volatile bool _paramsBusy;

        // metadata looked up once per firmware and parameter: the XML lookups are what made the first open slow
        private readonly System.Collections.Concurrent.ConcurrentDictionary<string, JObject> _paramMeta =
            new System.Collections.Concurrent.ConcurrentDictionary<string, JObject>();

        private JObject ParamMeta(string fw, string name)
        {
            return _paramMeta.GetOrAdd(fw + "|" + name, _ =>
            {
                string Meta(string k) => ParameterMetaDataRepository.GetParameterMetaData(name, k, fw) ?? "";
                var o = new JObject();
                var dn = Meta(ParameterMetaDataConstants.DisplayName);
                var desc = Meta(ParameterMetaDataConstants.Description);
                var units = Meta(ParameterMetaDataConstants.Units);
                var range = Meta(ParameterMetaDataConstants.Range);
                var opts = Meta(ParameterMetaDataConstants.Values);
                var bits = Meta(ParameterMetaDataConstants.Bitmask);
                if (dn != "") o["dn"] = dn;
                if (desc != "") o["d"] = desc;
                if (units != "") o["u"] = units;
                if (range != "") o["r"] = range;
                if (opts != "") o["o"] = opts;
                if (bits != "") o["b"] = bits;
                if (Meta(ParameterMetaDataConstants.ReadOnly).Equals("true", StringComparison.OrdinalIgnoreCase)) o["ro"] = true;
                if (ParameterMetaDataRepository.GetParameterRebootRequired(name, fw)) o["rb"] = true;
                return o;
            });
        }

        private FleetRow ParamRow(JObject m)
        {
            var key = (string)m["key"];
            var rows = BuildRows();
            return (key != null ? rows.FirstOrDefault(r => r.Mav.sysid + ":" + r.Mav.compid == key) : null) ?? rows.FirstOrDefault(r => r.Active);
        }

        private bool HandleParamsMessage(string type, JObject m)
        {
            switch (type)
            {
                case "paramsGet":
                    ParamsSend(ParamRow(m), (string)m["req"]);
                    return true;
                case "paramsRefresh":
                    ParamsRefresh(ParamRow(m));
                    return true;
                case "paramSet":
                    // exactly the vehicle named: never the selected one instead when the named one is gone
                    ParamSet(FindRow((string)m["key"]), (string)m["key"], (string)m["name"], m.Value<double?>("value"));
                    return true;
                case "paramsNative":
                    // Mission Planner's own config screens (calibration, tuning pages) for what is not on the web yet
                    WebEngineerScreen("CONFIG");
                    return true;
            }

            return false;
        }

        private void ParamsSend(FleetRow r, string req)
        {
            if (r == null)
            {
                _web.Post(new JObject { ["type"] = "paramsData", ["req"] = req, ["key"] = null, ["params"] = new JArray() });
                return;
            }

            var key = r.Mav.sysid + ":" + r.Mav.compid;
            var fw = r.Mav.cs.firmware.ToString();
            var list = r.Mav.param.ToList();
            var total = Math.Max(r.Mav.param.TotalReceived, list.Count);
            var name = r.Name;
            Task.Run(() =>
            {
                var arr = new JArray();
                var first = !_paramMeta.Keys.Any(k => k.StartsWith(fw + "|", StringComparison.Ordinal));
                if (first)
                    MainV2.instance.BeginInvokeIfRequired(() => _web.Post(new JObject
                    {
                        ["type"] = "paramsProgress", ["loading"] = true,
                        ["text"] = "Reading descriptions for " + list.Count + " " + fw + " parameters (first time only)…"
                    }));
                foreach (var p in list.OrderBy(x => x.Name, StringComparer.Ordinal))
                {
                    var o = new JObject
                    {
                        ["n"] = p.Name,
                        ["v"] = p.Value,
                        ["g"] = ParamGroups.Of(p.Name)
                    };
                    o.Merge(ParamMeta(fw, p.Name));
                    if (p.default_value.HasValue) o["def"] = p.default_value.Value;
                    arr.Add(o);
                }

                var msg = new JObject
                {
                    ["type"] = "paramsData", ["req"] = req, ["key"] = key, ["name"] = name, ["fw"] = fw,
                    ["count"] = arr.Count, ["total"] = total, ["engineer"] = _role == OpsRole.Engineer, ["params"] = arr
                };
                MainV2.instance.BeginInvokeIfRequired(() => _web.Post(msg));
            });
        }

        private void ParamsRefresh(FleetRow r)
        {
            if (r == null || _paramsBusy)
                return;
            _paramsBusy = true;
            var port = r.Port;
            uint sys = r.Mav.sysid;
            byte comp = r.Mav.compid;
            _web.Post(new JObject { ["type"] = "paramsProgress", ["loading"] = true, ["text"] = "Reading every parameter from " + r.Name + "…" });
            Task.Run(() =>
            {
                string why = null;
                try
                {
                    port.getParamList(sys, comp);
                }
                catch (Exception ex)
                {
                    why = ex.Message;
                }
                finally
                {
                    _paramsBusy = false;
                }

                MainV2.instance.BeginInvokeIfRequired(() =>
                {
                    _web.Post(new JObject { ["type"] = "paramsProgress", ["done"] = true, ["text"] = why == null ? "Parameters read" : "Read failed: " + why });
                    ParamsSend(r, null);
                });
            });
        }

        /// <summary>
        /// The one way a page sets a parameter: PARAMETERS, PLAN's fixes (terrain following, landing), RETURN's fixes.
        /// Engineer only, checked against the documented range and options. Answered with paramResult.
        /// </summary>
        private void ParamSet(FleetRow r, string key, string name, double? value)
        {
            Action<bool, string, bool> reply = (ok, text, needsReboot) => _web.Post(new JObject
            {
                ["type"] = "paramResult", ["key"] = key, ["name"] = name, ["ok"] = ok, ["text"] = text, ["reboot"] = needsReboot,
                ["value"] = r != null && name != null && r.Mav.param.ContainsKey(name) ? (double?)r.Mav.param[name].Value : null
            });
            if (_role != OpsRole.Engineer)
            {
                reply(false, "Not written: engineer only (unlock with the engineer PIN)", false);
                return;
            }

            if (r == null || r.Snapshot == null || !r.Snapshot.Connected)
            {
                reply(false, "Not written: " + (r != null ? r.Name : "vehicle " + key) + " is not connected", false);
                return;
            }

            if (string.IsNullOrEmpty(name) || !value.HasValue || double.IsNaN(value.Value) || !r.Mav.param.ContainsKey(name))
            {
                reply(false, "Not written: " + r.Name + " has no parameter " + name + " (or its parameters are still loading)", false);
                return;
            }

            var fw = r.Mav.cs.firmware.ToString();
            if (ParameterMetaDataRepository.GetParameterMetaData(name, ParameterMetaDataConstants.ReadOnly, fw).Equals("true", StringComparison.OrdinalIgnoreCase))
            {
                reply(false, "Not written: " + name + " is read-only", false);
                return;
            }

            var bad = ParamGroups.Check(value.Value,
                ParameterMetaDataRepository.GetParameterMetaData(name, ParameterMetaDataConstants.Range, fw),
                ParameterMetaDataRepository.GetParameterMetaData(name, ParameterMetaDataConstants.Values, fw));
            if (bad != null)
            {
                reply(false, "Not written: " + name + " " + value.Value.ToString(CultureInfo.InvariantCulture) + " is " + bad, false);
                return;
            }

            var port = r.Port;
            uint sys = r.Mav.sysid;
            byte comp = r.Mav.compid;
            var vname = r.Name;
            var reboot = ParameterMetaDataRepository.GetParameterRebootRequired(name, fw);
            Task.Run(() =>
            {
                string why = null;
                try
                {
                    if (!port.setParam(sys, comp, name, value.Value))
                        why = "the vehicle did not confirm";
                }
                catch (Exception ex)
                {
                    why = ex.Message;
                }

                MainV2.instance.BeginInvokeIfRequired(() =>
                {
                    var text = why == null
                        ? vname + ": " + name + " = " + value.Value.ToString(CultureInfo.InvariantCulture) + (reboot ? " · takes effect after a reboot" : "")
                        : "Not written: " + why;
                    log.Info("OpsGCS param " + vname + " " + name + " = " + value.Value.ToString(CultureInfo.InvariantCulture) + ": " + (why ?? "ok"));
                    _alerts.Add(vname, why == null ? HealthLevel.Ok : HealthLevel.Caution, why == null ? "Parameter " + name + " set" : "Parameter " + name + " not set: " + why);
                    reply(why == null, text, reboot && why == null);
                });
            });
        }
    }
}
