using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// PLAN → SURVEY: the page sends the area and the options, this side answers with the mission items, the track to
    /// draw and the statistics (Core/SurveyGrid over Mission Planner's own grid), with the ground under it from SRTM.
    /// Nothing here reaches a vehicle: the items join the PLAN draft and are written with it.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private static string UserCamerasPath
        {
            get { return Path.Combine(Settings.GetUserDataDirectory(), "cameras.xml"); }
        }

        /// <summary>True when the message was a survey request.</summary>
        private bool HandleSurveyMessage(string type, JObject m)
        {
            switch (type)
            {
                case "planSurvey":
                    Task.Run(() => PlanSurvey(m));
                    return true;
                case "planFleetSurvey":
                    Task.Run(() => PlanFleetSurvey(m));
                    return true;
                case "planFleetCheck":
                    Task.Run(() => PlanFleetCheck(m));
                    return true;
                case "planSurveyCams":
                    PostSurveyCameras(null, null);
                    return true;
                case "planSurveyCamSave":
                    SaveSurveyCamera(m["camera"] as JObject);
                    return true;
            }

            return false;
        }

        private static double? SurveyGround(double lat, double lon)
        {
            var a = srtm.getAltitude(lat, lon);
            if (a == null) return null;
            if (a.currenttype == srtm.tiletype.valid) return a.alt;
            if (a.currenttype == srtm.tiletype.ocean) return 0;
            return null;
        }

        private void PlanSurvey(JObject m)
        {
            JObject reply;
            try
            {
                var o = SurveyOptions.FromJson(m["options"] as JObject);
                var area = SurveyArea(m["area"]);
                var h = m["home"] as JObject;
                var home = h == null ? null : new[] { h.Value<double>("lat"), h.Value<double>("lon") };
                var height = area.Count == 0 ? o.Alt : SurveyGrid.PlanHeight(o, area, SurveyGround);
                if (!height.HasValue)
                {
                    reply = new JObject { ["ok"] = false, ["pending"] = true, ["why"] = "The ground height of the area is still loading (SRTM)" };
                }
                else
                {
                    var r = SurveyGrid.Build(area, o, home, height.Value);
                    // home's height as PLAN has it, else the ground there
                    var homeAmsl = m.Value<double?>("homeAmsl") ?? (home == null ? null : SurveyGround(home[0], home[1]));
                    SurveyGrid.Terrain(r, o, homeAmsl, SurveyGround);
                    reply = SurveyGrid.ToJson(r);
                }
            }
            catch (Exception ex)
            {
                log.Error("OpsGCS survey", ex);
                reply = new JObject { ["ok"] = false, ["why"] = "Survey not computed: " + (ex.InnerException ?? ex).Message };
            }

            reply["type"] = "planSurvey";
            reply["id"] = m["id"];
            PostPlan(reply);
        }

        private static List<double[]> SurveyArea(JToken a)
        {
            return ((a as JArray) ?? new JArray()).OfType<JArray>().Where(p => p.Count >= 2).Select(p => new[] { p[0].Value<double>(), p[1].Value<double>() }).ToList();
        }

        /// <summary>One survey shared between several vehicles (Core/FleetSurvey). Answers with a mission for each; nothing is written.</summary>
        private void PlanFleetSurvey(JObject m)
        {
            JObject reply;
            try
            {
                var o = SurveyOptions.FromJson(m["options"] as JObject);
                var fleet = ((m["vehicles"] as JArray) ?? new JArray()).OfType<JObject>().Select(v => FleetSurvey.VehicleFromJson(v, SurveyGround)).ToList();
                if (m["patrol"] is JObject)
                {
                    // fleet patrol (18 Dec, Core/FleetPatrol): continuous revisits, Johnson resolution, cells, reliefs
                    var po = PatrolOptions.FromJson((JObject)m["patrol"]);
                    var prio = ((m["priority"] as JArray) ?? new JArray()).OfType<JObject>().Select(a => new PriorityArea
                    {
                        Level = a.Value<int?>("level") == 2 ? 2 : 1,
                        Points = ((a["points"] as JArray) ?? new JArray()).OfType<JArray>().Where(q => q.Count >= 2).Select(q => new[] { q[0].Value<double>(), q[1].Value<double>() }).ToList()
                    }).ToList();
                    var pr = FleetPatrol.Build(SurveyArea(m["area"]), prio, o, po, Math.Max(0, m.Value<double?>("gapSec") ?? 60), fleet,
                        _cfg.PlanMinClearanceM, _cfg.SepHorzM, _cfg.SepVertM, SurveyGround);
                    reply = FleetPatrol.ToJson(pr, po);
                    reply["terrainMissing"] = fleet.Any(v => !SurveyGround(v.HomeLat, v.HomeLon).HasValue) || SurveyArea(m["area"]).Any(p => !SurveyGround(p[0], p[1]).HasValue);
                    reply["type"] = "planFleetSurvey";
                    reply["id"] = m["id"];
                    PostPlan(reply);
                    return;
                }

                var r = FleetSurvey.Build(SurveyArea(m["area"]), o, m.Value<double?>("gsdCm") ?? 0, Math.Max(0, m.Value<double?>("gapSec") ?? 60), fleet,
                    _cfg.PlanMinClearanceM, _cfg.SepHorzM, _cfg.SepVertM, SurveyGround);
                reply = FleetSurvey.ToJson(r);
                if (r.Conflicts.Count > 0)
                    reply["gapOk"] = FleetSeparation.GapThatClears(r.Routes, r.Tracks, _cfg.SepHorzM, _cfg.SepVertM, Math.Max(0, m.Value<double?>("gapSec") ?? 60));
                // heights are only as good as the terrain: the page asks again until the tiles are here
                reply["terrainMissing"] = fleet.Any(v => !SurveyGround(v.HomeLat, v.HomeLon).HasValue) || SurveyArea(m["area"]).Any(p => !SurveyGround(p[0], p[1]).HasValue);
            }
            catch (Exception ex)
            {
                log.Error("OpsGCS fleet survey", ex);
                reply = new JObject { ["ok"] = false, ["why"] = "Fleet survey not computed: " + (ex.InnerException ?? ex).Message };
            }

            reply["type"] = "planFleetSurvey";
            reply["id"] = m["id"];
            PostPlan(reply);
        }

        /// <summary>The fleet plan's drafts as they stand now, hand edits included, flown on the clock against each other.</summary>
        private void PlanFleetCheck(JObject m)
        {
            var reply = new JObject { ["type"] = "planFleetCheck", ["id"] = m["id"] };
            try
            {
                var gap = Math.Max(0, m.Value<double?>("gapSec") ?? 60);
                var routes = ((m["routes"] as JArray) ?? new JArray()).OfType<JObject>().Select((r, i) =>
                {
                    var h = r["home"] as JObject;
                    if (h == null)
                        throw new ArgumentException((string)r["name"] + " has no home");
                    double la = h.Value<double>("lat"), lo = h.Value<double>("lon");
                    return new FleetRoute
                    {
                        Key = (string)r["key"], Name = (string)r["name"], Airframe = (string)r["airframe"] ?? "", Cruise = r.Value<double?>("cruise") ?? 10, StartSec = i * gap,
                        HomeLat = la, HomeLon = lo, HomeAmsl = h.Value<double?>("alt") ?? SurveyGround(la, lo) ?? 0, Items = r["items"] as JArray ?? new JArray()
                    };
                }).ToList();
                var tracks = routes.Select(r => FleetSeparation.Fly(r, SurveyGround)).ToList();
                var conflicts = FleetSeparation.Check(routes, tracks, _cfg.SepHorzM, _cfg.SepVertM);
                foreach (var p in FleetSeparation.ToJson(routes, tracks, conflicts).Properties())
                    reply[p.Name] = p.Value;
                if (conflicts.Count > 0)
                    reply["gapOk"] = FleetSeparation.GapThatClears(routes, tracks, _cfg.SepHorzM, _cfg.SepVertM, gap);
            }
            catch (Exception ex)
            {
                log.Error("OpsGCS fleet check", ex);
                reply["error"] = (ex.InnerException ?? ex).Message;
            }

            PostPlan(reply);
        }

        /// <summary>The camera list, with the outcome of a save when there was one.</summary>
        private void PostSurveyCameras(string saved, string error)
        {
            var cams = SurveyCamera.Load(Path.Combine(Settings.GetRunningDirectory(), "camerasBuiltin.xml"), UserCamerasPath);
            PostPlan(new JObject
            {
                ["type"] = "planSurveyCams",
                ["cameras"] = new JArray(cams.Select(c => c.ToJson())),
                ["saved"] = saved,
                ["error"] = error
            });
        }

        private void SaveSurveyCamera(JObject camera)
        {
            try
            {
                var c = SurveyCamera.FromJson(camera);
                var path = UserCamerasPath;
                var xml = SurveyCamera.AddTo(File.Exists(path) ? File.ReadAllText(path) : null, c);
                var tmp = path + ".tmp";
                File.WriteAllText(tmp, xml);
                if (File.Exists(path))
                    File.Replace(tmp, path, null);
                else
                    File.Move(tmp, path);
                PostSurveyCameras(c.Name, null);
            }
            catch (Exception ex)
            {
                log.Warn("OpsGCS camera save", ex);
                PostSurveyCameras(null, ex.Message);
            }
        }
    }
}
