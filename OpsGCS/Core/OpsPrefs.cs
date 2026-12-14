using System;
using System.IO;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// Settings changed on the PREFERENCES screen that the host keeps: the camera and terrain-warning figures.
    /// Saved in the user's data folder (Documents\Mission Planner\opsgcs-prefs.json) so they survive unpacking a new
    /// build, and applied over opsgcs.json at start. Link, telemetry and map-cache settings live in Mission
    /// Planner's own settings (config.xml), as on its Planner page.
    /// </summary>
    public static class OpsPrefs
    {
        public const string FileName = "opsgcs-prefs.json";

        /// <summary>Applies the user-folder file, if any, over <paramref name="cfg"/>. Returns true when one was found.</summary>
        public static bool Apply(OpsConfig cfg, string userDir)
        {
            try
            {
                var path = Path.Combine(userDir ?? "", FileName);
                if (cfg == null || !File.Exists(path))
                    return false;
                var o = JObject.Parse(File.ReadAllText(path));
                if (o["Camera"] is JObject cam)
                    cfg.Camera = Clean(cam.ToObject<CameraConfig>());
                if (o["Terrain"] is JObject ter)
                    cfg.Terrain = Clean(ter.ToObject<TerrainWarnConfig>());
                return true;
            }
            catch
            {
                return false; // unreadable: keep opsgcs.json's figures
            }
        }

        /// <summary>Writes the camera and terrain sections of <paramref name="cfg"/> to the user folder. Null when saved, else why not.</summary>
        public static string Save(OpsConfig cfg, string userDir)
        {
            try
            {
                Directory.CreateDirectory(userDir);
                var o = new JObject
                {
                    ["Camera"] = JObject.FromObject(cfg.Camera ?? new CameraConfig()),
                    ["Terrain"] = JObject.FromObject(cfg.Terrain ?? new TerrainWarnConfig())
                };
                File.WriteAllText(Path.Combine(userDir, FileName), o.ToString(Formatting.Indented));
                return null;
            }
            catch (Exception ex)
            {
                return ex.Message;
            }
        }

        /// <summary>Keeps camera figures in sensible ranges (a typed 0 or 500 must not break the footprint).</summary>
        public static CameraConfig Clean(CameraConfig c)
        {
            c = c ?? new CameraConfig();
            c.FovDeg = Clamp(c.FovDeg, 1, 170, 60);
            c.MaxRangeM = Clamp(c.MaxRangeM, 500, 50000, 15000);
            c.RecomputeMoveM = Clamp(c.RecomputeMoveM, 10, 1000, 60);
            return c;
        }

        public static TerrainWarnConfig Clean(TerrainWarnConfig t)
        {
            t = t ?? new TerrainWarnConfig();
            t.LookaheadSec = Clamp(t.LookaheadSec, 5, 120, 30);
            t.WarnSec = Clamp(t.WarnSec, 1, t.LookaheadSec, Math.Min(15, t.LookaheadSec));
            t.ClearanceM = Clamp(t.ClearanceM, 0, 500, 30);
            t.GroundM = Clamp(t.GroundM, 1, 50, 8);
            t.AirborneM = Clamp(t.AirborneM, t.GroundM + 1, 300, 20);
            t.EscapeDelaySec = Clamp(t.EscapeDelaySec, 2, 30, 5);
            t.EscapeSysids = System.Text.RegularExpressions.Regex.Replace(t.EscapeSysids ?? "", @"[^0-9,* ]", "").Trim();
            return t;
        }

        /// <summary>A stream rate in Hz as Mission Planner's Planner page offers it (0 = off, up to 50).</summary>
        public static int CleanRate(double hz)
        {
            return (int)Math.Round(Clamp(hz, 0, 50, 2));
        }

        /// <summary>The GCS's own MAVLink system id: 1..255 (255 is the usual GCS id).</summary>
        public static int CleanGcsId(double id)
        {
            return (int)Math.Round(Clamp(id, 1, 255, 255));
        }

        private static double Clamp(double v, double lo, double hi, double fallback)
        {
            if (double.IsNaN(v) || double.IsInfinity(v))
                return fallback;
            return Math.Max(lo, Math.Min(hi, v));
        }
    }
}
