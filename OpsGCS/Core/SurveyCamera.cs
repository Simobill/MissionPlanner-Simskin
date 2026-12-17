using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>A survey camera as Mission Planner keeps it: focal length and sensor in mm, image in pixels.</summary>
    public sealed class SurveyCamera
    {
        public string Name = "";
        public double FocalMm, SensorW, SensorH, ImageW, ImageH;
        public bool User;                      // from the operator's cameras.xml, not the built-in list

        /// <summary>A camera on a gimbal: the survey commands its angle at the start (DO_MOUNT_CONTROL).</summary>
        public bool Gimbal;

        /// <summary>Degrees below the horizon the camera looks, ahead of the aircraft. 90 = straight down, as a mapping camera.</summary>
        public double TiltDeg = 90;

        public bool Oblique
        {
            get { return TiltDeg < 89.5; }
        }

        /// <summary>Flatter than this the far edge of the picture is the horizon, and spacing photos by it means nothing.</summary>
        public const double MinTiltDeg = 15;

        public bool Valid
        {
            get { return Ok(FocalMm, 5000) && Ok(SensorW, 1000) && Ok(SensorH, 1000) && Ok(ImageW, 1e6) && Ok(ImageH, 1e6); }
        }

        private bool Same(SurveyCamera c)
        {
            return c.FocalMm == FocalMm && c.SensorW == SensorW && c.SensorH == SensorH && c.ImageW == ImageW && c.ImageH == ImageH;
        }

        private static bool Ok(double v, double max)
        {
            return v > 0 && v <= max;          // false for NaN
        }

        /// <summary>Null when the page sends no camera or one with a figure missing.</summary>
        public static SurveyCamera FromJson(JObject o)
        {
            if (o == null)
                return null;
            try
            {
                var c = new SurveyCamera
                {
                    Name = ((string)o["name"] ?? "").Trim(),
                    FocalMm = o.Value<double?>("flen") ?? 0, SensorW = o.Value<double?>("senw") ?? 0, SensorH = o.Value<double?>("senh") ?? 0,
                    ImageW = o.Value<double?>("imgw") ?? 0, ImageH = o.Value<double?>("imgh") ?? 0
                };
                c.Gimbal = o.Value<bool?>("gimbal") == true;
                if (c.Gimbal)
                    c.TiltDeg = Math.Max(MinTiltDeg, Math.Min(90, o.Value<double?>("tilt") ?? 90));
                return c.Valid ? c : null;
            }
            catch (FormatException)
            {
                return null;
            }
        }

        public JObject ToJson()
        {
            return new JObject { ["name"] = Name, ["flen"] = FocalMm, ["senw"] = SensorW, ["senh"] = SensorH, ["imgw"] = ImageW, ["imgh"] = ImageH, ["user"] = User };
        }

        // ------------------------------------------------------------------ camerasBuiltin.xml and cameras.xml

        private static double Num(XElement cam, string name)
        {
            var e = cam.Element(name);
            double v;
            return e != null && double.TryParse(e.Value.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out v) ? v : 0;
        }

        /// <summary>Cameras in one of Mission Planner's camera files; entries with a figure missing are left out.</summary>
        public static List<SurveyCamera> Parse(string xml, bool user)
        {
            var root = XDocument.Parse(xml).Root;
            if (root == null)
                return new List<SurveyCamera>();
            return root.Elements("Camera").Select(c => new SurveyCamera
            {
                Name = ((string)c.Element("name") ?? "").Trim(),
                FocalMm = Num(c, "flen"), ImageH = Num(c, "imgh"), ImageW = Num(c, "imgw"), SensorH = Num(c, "senh"), SensorW = Num(c, "senw"),
                User = user
            }).Where(c => c.Name.Length > 0 && c.Valid).ToList();
        }

        /// <summary>Built-in cameras, then the operator's; the operator's version of a name wins. A damaged file is skipped.</summary>
        public static List<SurveyCamera> Load(string builtinPath, string userPath)
        {
            var all = new Dictionary<string, SurveyCamera>();
            foreach (var f in new[] { Tuple.Create(builtinPath, false), Tuple.Create(userPath, true) })
            {
                try
                {
                    if (File.Exists(f.Item1))
                        foreach (var c in Parse(File.ReadAllText(f.Item1), f.Item2))
                        {
                            // Mission Planner copies its whole list into cameras.xml: an entry equal to the built-in one is not the operator's own
                            SurveyCamera b;
                            if (all.TryGetValue(c.Name, out b) && b.Same(c))
                                continue;
                            all[c.Name] = c;
                        }
                }
                catch (Exception)
                {
                    // Mission Planner ignores a bad camera file too; the rest of the list still works
                }
            }

            return all.Values.OrderByDescending(c => c.User).ThenBy(c => c.Name, StringComparer.OrdinalIgnoreCase).ToList();
        }

        /// <summary>
        /// The camera file with this camera added, or replacing the one of the same name. Same format as Mission Planner's
        /// survey screen, so both read it. A file that cannot be read is an error: it is never overwritten.
        /// </summary>
        public static string AddTo(string xml, SurveyCamera c)
        {
            if (c == null || !c.Valid || string.IsNullOrWhiteSpace(c.Name))
                throw new ArgumentException("the camera needs a name, focal length, sensor size and image size");
            var doc = string.IsNullOrWhiteSpace(xml) ? new XDocument(new XElement("Cameras")) : XDocument.Parse(xml);
            if (doc.Root == null || doc.Root.Name != "Cameras")
                throw new ArgumentException("cameras.xml is not a Mission Planner camera file");
            doc.Root.Elements("Camera").Where(e => ((string)e.Element("name") ?? "").Trim() == c.Name.Trim()).Remove();
            Func<string, double, XElement> n = (k, v) => new XElement(k, v.ToString("R", CultureInfo.InvariantCulture));
            doc.Root.Add(new XElement("Camera", new XElement("name", c.Name.Trim()), n("flen", c.FocalMm), n("imgh", c.ImageH), n("imgw", c.ImageW),
                n("senh", c.SensorH), n("senw", c.SensorW)));
            return doc.ToString();
        }
    }
}
