using System;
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
                var area = ((m["area"] as JArray) ?? new JArray()).OfType<JArray>().Where(p => p.Count >= 2)
                    .Select(p => new[] { p[0].Value<double>(), p[1].Value<double>() }).ToList();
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
