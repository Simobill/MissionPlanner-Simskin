using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// The shared zone picture (no-fly and threat zones), one for every mission and vehicle, kept in one JSON file.
    /// Every start of the program begins with an empty picture (owner's decision, 17 Dec): what the last session left
    /// moves to zones-previous.json, from where the operator can bring it back. Fence zones are not stored here: they
    /// belong to a mission.
    /// The page owns the format; this side keeps it as page JSON and maps it to <see cref="Zone"/> for checks.
    /// </summary>
    public class ZoneStore
    {
        public readonly string File;
        private readonly object _lock = new object();
        private JArray _zones = new JArray();
        public int Revision { get; private set; }

        public ZoneStore(string file)
        {
            File = file;
        }

        /// <summary>Where the last session's zones wait after <see cref="StartFresh"/>.</summary>
        public string PreviousFile
        {
            get { return Path.Combine(Path.GetDirectoryName(File) ?? "", Path.GetFileNameWithoutExtension(File) + "-previous.json"); }
        }

        /// <summary>How many zones <see cref="RestorePrevious"/> would bring back.</summary>
        public int PreviousCount { get; private set; }

        /// <summary>
        /// Reads what the last session left and empties the picture. The zones move to <see cref="PreviousFile"/>; a
        /// session that left none does not overwrite the ones kept there. Returns how many were put aside.
        /// </summary>
        public int StartFresh()
        {
            Load();
            lock (_lock)
            {
                var left = _zones;
                if (left.Count > 0)
                {
                    try
                    {
                        Write(PreviousFile, left);
                        Write(File, new JArray());
                    }
                    catch (Exception)
                    {
                        // the disk refused: this session still starts empty, and the files stay as they are
                    }
                }

                _zones = new JArray();
                Revision++;
                PreviousCount = Read(PreviousFile).Count;
                return left.Count;
            }
        }

        /// <summary>Adds the last session's zones to the picture (those already in it, by id, are left as they are). Returns how many came back.</summary>
        public int RestorePrevious()
        {
            lock (_lock)
            {
                var have = new HashSet<string>(_zones.OfType<JObject>().Select(z => (string)z["id"]));
                var back = Read(PreviousFile).OfType<JObject>().Where(z => !have.Contains((string)z["id"])).ToList();
                if (back.Count > 0)
                    Save(new JArray(_zones.Concat(back)));
                return back.Count;
            }
        }

        private static JArray Read(string file)
        {
            try
            {
                return System.IO.File.Exists(file) ? Clean(JObject.Parse(System.IO.File.ReadAllText(file))["zones"] as JArray) : new JArray();
            }
            catch (Exception)
            {
                return new JArray();
            }
        }

        private static void Write(string file, JArray zones)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            var tmp = file + ".tmp";
            System.IO.File.WriteAllText(tmp, new JObject { ["version"] = 1, ["zones"] = zones }.ToString(Formatting.Indented));
            if (System.IO.File.Exists(file))
                System.IO.File.Replace(tmp, file, null);
            else
                System.IO.File.Move(tmp, file);
        }

        public void Load()
        {
            lock (_lock)
            {
                try
                {
                    if (System.IO.File.Exists(File))
                    {
                        var o = JObject.Parse(System.IO.File.ReadAllText(File));
                        _zones = Clean(o["zones"] as JArray);
                    }
                }
                catch (Exception)
                {
                    // keep a damaged file for inspection and start empty rather than fail start-up
                    try
                    {
                        System.IO.File.Copy(File, File + ".bad", true);
                    }
                    catch (Exception)
                    {
                    }

                    _zones = new JArray();
                }

                Revision++;
            }
        }

        public JArray Json()
        {
            lock (_lock)
                return (JArray)_zones.DeepClone();
        }

        public List<Zone> Zones()
        {
            lock (_lock)
                return _zones.OfType<JObject>().Select(FromJson).Where(z => z != null).ToList();
        }

        /// <summary>Replaces the whole picture. Only no-fly and threat zones are kept.</summary>
        public void Save(JArray zones)
        {
            lock (_lock)
            {
                _zones = Clean(zones);
                Revision++;
                Write(File, _zones);
            }
        }

        private static JArray Clean(JArray zones)
        {
            var r = new JArray();
            if (zones == null)
                return r;
            foreach (var z in zones.OfType<JObject>())
            {
                if (ZoneKind.IsShared((string)z["kind"]) && FromJson(z) != null)
                    r.Add(z.DeepClone());
            }

            return r;
        }

        /// <summary>Page zone JSON to a zone, or null when it is not usable.</summary>
        public static Zone FromJson(JObject o)
        {
            if (o == null)
                return null;
            var z = new Zone
            {
                Id = (string)o["id"] ?? Guid.NewGuid().ToString("N"),
                Kind = (string)o["kind"],
                Shape = (string)o["shape"] ?? "circle",
                Name = (string)o["name"] ?? "",
                Lat = Num(o, "lat") ?? 0,
                Lon = Num(o, "lon") ?? 0,
                Radius = Num(o, "radius") ?? 0,
                Floor = Num(o, "floor"),
                Ceiling = Num(o, "ceiling"),
                Enforce = o.Value<bool?>("enforce") ?? false,
                Preset = (string)o["preset"],
                SiteHeight = Num(o, "siteH") ?? 2,
                EffCeiling = Num(o, "effCeil") ?? 0,
                EffFloor = Num(o, "effFloor") ?? 0,
                NeedsLos = o.Value<bool?>("los") ?? true,
                Notes = (string)o["notes"],
                Identity = (string)o["ident"],
                AirRange = Num(o, "airR") ?? 0
            };
            var pts = o["points"] as JArray;
            if (pts != null)
            {
                foreach (var p in pts.OfType<JArray>())
                {
                    if (p.Count >= 2)
                        z.Points.Add(new[] { p[0].Value<double>(), p[1].Value<double>() });
                }
            }

            var posOk = Math.Abs(z.Lat) <= 90 && Math.Abs(z.Lon) <= 180;
            if (z.IsCircle)
                return z.Radius > 0 && posOk ? z : null;
            if (z.IsPoint)
                return posOk && (z.Lat != 0 || z.Lon != 0) ? z : null;   // ROI, fence return point
            return z.Points.Count >= 3 ? z : null;
        }

        private static double? Num(JObject o, string k)
        {
            var t = o[k];
            if (t == null || t.Type == JTokenType.Null)
                return null;
            if (t.Type == JTokenType.String)
            {
                double d;
                return double.TryParse((string)t, NumberStyles.Float, CultureInfo.InvariantCulture, out d) ? d : (double?)null;
            }

            return t.Value<double>();
        }
    }
}
