using System;
using System.Collections.Generic;
using System.Linq;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>What Mission Planner's survey screen (Grid/GridUI) asks for, as the PLAN page sends it. Metres, m/s, degrees.</summary>
    public sealed class SurveyOptions
    {
        public string Pattern = "grid";        // grid | cross | corridor | spiral
        public double Alt = 100;
        public int Frame = 3;                  // 3 above home, 10 above terrain, 0 AMSL
        public double? Angle;                  // null: along the longest side
        public SurveyCamera Camera;            // null: spacing by hand
        public bool CamForward = true;         // "Camera top facing forward"
        public double Overlap = 50, Sidelap = 60;
        public bool ManualSpacing;
        public double LaneM = 50, ShotM;       // used when ManualSpacing, or without a camera
        public double Overshoot1, Overshoot2, LeadIn1, LeadIn2;
        public string StartFrom = "home";      // home | bl | tl | br | tr | point
        public int StartPoint = 1;             // 1-based corner of the area
        public double MinLaneSep;              // lanes skipped between neighbours (wide turns)
        public bool OptimiseDistance;          // choose the next lane from the end of the overshoot
        public double CorridorW = 100;
        public int Laps, ClockwiseLaps;        // spiral; laps 0 = as many as fit, clockwise -1 = all
        public bool MatchPerimeter;
        public string Trigger = "dist";        // dist | digicam | repeat | servo | none
        public bool BreakStarts = true;        // trigger on and off at each lane
        public double RepServo = 5, RepPwm = 1100, RepCycle = 2;
        public double SetServo = 5, SetLow = 1100, SetHigh = 1900;
        public double Speed = 5;
        public bool UseSpeed;
        public int SpeedType;                  // DO_CHANGE_SPEED param 1: 0 airspeed (plane), 1 ground speed
        public double RestoreSpeed;            // sent after the survey when > 0
        public double Delay;                   // copter: hold at each waypoint, seconds
        public bool Spline;
        public double? HeadingHold;
        public int Split = 1, Part = 1;

        private static double Num(JObject o, string k, double dflt, double lo, double hi)
        {
            var t = o[k];
            if (t == null || t.Type == JTokenType.Null || (t.Type != JTokenType.Integer && t.Type != JTokenType.Float))
                return dflt;
            var v = t.Value<double>();
            return double.IsNaN(v) || double.IsInfinity(v) ? dflt : Math.Max(lo, Math.Min(hi, v));
        }

        private static string Pick(JObject o, string k, string dflt, params string[] allowed)
        {
            var s = (string)o[k];
            return s != null && allowed.Contains(s) ? s : dflt;
        }

        private static bool Flag(JObject o, string k, bool dflt)
        {
            var t = o[k];
            return t != null && t.Type == JTokenType.Boolean ? t.Value<bool>() : dflt;
        }

        /// <summary>Reads the page's options. Anything missing keeps its default; numbers are held to Mission Planner's ranges.</summary>
        public static SurveyOptions FromJson(JObject o)
        {
            var r = new SurveyOptions();
            if (o == null)
                return r;
            r.Pattern = Pick(o, "pattern", r.Pattern, "grid", "cross", "corridor", "spiral");
            r.Alt = Num(o, "alt", r.Alt, 1, 99999);
            var f = (int)Num(o, "frame", 3, 0, 255);
            r.Frame = f == 0 || f == 10 ? f : 3;
            if (o["angle"] != null && o["angle"].Type != JTokenType.Null)
                r.Angle = (Num(o, "angle", 0, -360, 720) % 360 + 360) % 360;
            r.Camera = SurveyCamera.FromJson(o["camera"] as JObject);
            r.CamForward = Flag(o, "camForward", true);
            r.Overlap = Num(o, "overlap", r.Overlap, 0, 95);
            r.Sidelap = Num(o, "sidelap", r.Sidelap, 0, 95);
            r.ManualSpacing = Flag(o, "manual", false);
            r.LaneM = Num(o, "laneM", r.LaneM, 0.3, 9999);
            r.ShotM = Num(o, "shotM", r.ShotM, 0, 5000);
            r.Overshoot1 = Num(o, "overshoot1", 0, -999, 9999);
            r.Overshoot2 = Num(o, "overshoot2", 0, -999, 9999);
            r.LeadIn1 = Num(o, "leadIn1", 0, -999, 9999);
            r.LeadIn2 = Num(o, "leadIn2", 0, -999, 9999);
            r.StartFrom = Pick(o, "startFrom", r.StartFrom, "home", "bl", "tl", "br", "tr", "point");
            r.StartPoint = (int)Num(o, "startPoint", 1, 1, 9999);
            r.MinLaneSep = Math.Floor(Num(o, "minLaneSep", 0, 0, 9999));
            r.OptimiseDistance = Flag(o, "optimise", false);
            r.CorridorW = Num(o, "corridorW", r.CorridorW, 1, 5000);
            r.Laps = (int)Num(o, "laps", 0, 0, 9999);
            r.ClockwiseLaps = (int)Num(o, "clockwiseLaps", 0, -1, 9999);
            r.MatchPerimeter = Flag(o, "matchPerimeter", false);
            r.Trigger = Pick(o, "trigger", r.Trigger, "dist", "digicam", "repeat", "servo", "none");
            r.BreakStarts = Flag(o, "breakStarts", true);
            r.RepServo = Num(o, "repServo", r.RepServo, 1, 32);
            r.RepPwm = Num(o, "repPwm", r.RepPwm, 0, 5000);
            r.RepCycle = Num(o, "repCycle", r.RepCycle, 0.1, 5000);
            r.SetServo = Num(o, "setServo", r.SetServo, 1, 32);
            r.SetLow = Num(o, "setLow", r.SetLow, 0, 5000);
            r.SetHigh = Num(o, "setHigh", r.SetHigh, 0, 5000);
            r.Speed = Num(o, "speed", r.Speed, 0.1, 360);
            r.UseSpeed = Flag(o, "useSpeed", false);
            r.SpeedType = (int)Num(o, "speedType", 0, 0, 1);
            r.RestoreSpeed = Num(o, "restoreSpeed", 0, 0, 360);
            r.Delay = Num(o, "delay", 0, 0, 9999);
            r.Spline = Flag(o, "spline", false);
            if (o["headingHold"] != null && o["headingHold"].Type != JTokenType.Null)
                r.HeadingHold = (Num(o, "headingHold", 0, -360, 720) % 360 + 360) % 360;
            if (r.Camera != null && r.Camera.Oblique)
            {
                // it looks ahead along the lane: top forward, and the nose has to follow the track
                r.CamForward = true;
                r.HeadingHold = null;
            }

            r.Split = (int)Num(o, "split", 1, 1, 300);
            r.Part = Math.Min(r.Split, (int)Num(o, "part", 1, 1, 300));
            return r;
        }
    }

    /// <summary>A point of the survey track. Tags as Mission Planner's grid: S start, SM trigger on, M photo, C corridor bend, ME trigger off, E end.</summary>
    public sealed class SurveyPoint
    {
        public double Lat, Lon, Hdg;
        public string Tag;
    }

    public sealed class SurveyResult
    {
        public string Error;
        public double Angle, LaneM, ShotM, FootW, FootH, GsdCm, PlanHeightM;
        public List<SurveyPoint> Track = new List<SurveyPoint>();    // the chosen part
        public List<List<SurveyPoint>> Parts = new List<List<SurveyPoint>>();
        public JArray Items = new JArray();
        public double AreaM2, LengthM;
        public int Lanes, Shots;
        // terrain under the track
        public double? GroundMin, GroundMax, AglMin, AglMax, OverlapMin, SidelapMin, GsdMaxCm;
        public bool TerrainMissing;
    }

    /// <summary>
    /// The survey of PLAN → SURVEY: Mission Planner's grid (ExtLibs/Utilities/Grid.cs) with its options, turned into
    /// mission items the way GridUI's Accept does. Pure. Differences from GridUI, each on purpose:
    ///  - the area is worked on the central meridian of its UTM zone, so the lane angle is a true bearing and an area
    ///    or home across a zone edge (24°E, east Attica) does not pick the wrong start corner;
    ///  - the corridor is generated here: Mission Planner's needs three points and puts a point at 0°N 0°E when two
    ///    segments are in line;
    ///  - splitting gives one part per sortie instead of a chain of DO_JUMPs in one mission.
    /// </summary>
    public static class SurveyGrid
    {
        public const int MaxLanes = 1500;
        public const int MaxShots = 60000;
        private const double D2R = Math.PI / 180;
        private static readonly object GridLock = new object();   // Grid.StartPointLatLngAlt is static

        // ------------------------------------------------------------------ camera

        private const double FarLimitDeg = 5;            // the far edge of an oblique photo counts to 5° below the horizon at most

        /// <summary>Distance ahead of the aircraft where an oblique photo starts; 0 when the photo reaches under or behind it.</summary>
        public static double NearM(SurveyCamera c, double heightM)
        {
            if (c == null || !c.Oblique)
                return 0;
            var down = c.TiltDeg * D2R + Math.Atan(c.SensorH / 2 / c.FocalMm);
            return down >= Math.PI / 2 ? 0 : heightM / Math.Tan(down);
        }

        /// <summary>
        /// Ground footprint (across, along the image) and ground resolution at a height. An oblique camera (gimbal) sees
        /// a trapezium ahead: its length on the ground, its width at the near edge (the narrowest, so neighbouring lanes
        /// always meet), and the resolution at the centre of the picture.
        /// </summary>
        public static void Footprint(SurveyCamera c, double heightM, out double w, out double h, out double gsdCm)
        {
            if (c.Oblique)
            {
                double tilt = c.TiltDeg * D2R, half = Math.Atan(c.SensorH / 2 / c.FocalMm);
                double near = tilt + half, far = Math.Max(FarLimitDeg * D2R, tilt - half);
                h = heightM / Math.Tan(far) - heightM / Math.Tan(near);
                w = c.SensorW / c.FocalMm * heightM / Math.Sin(near) * Math.Cos(half);
                gsdCm = c.SensorH * heightM / Math.Sin(tilt) / c.FocalMm / c.ImageH * 100;
                return;
            }

            w = c.SensorW * heightM / c.FocalMm;
            h = c.SensorH * heightM / c.FocalMm;
            gsdCm = c.ImageH > 0 ? h / c.ImageH * 100 : 0;
        }

        /// <summary>Lane and photo spacing from the overlaps. Camera top forward: the image's short side lies along the track.</summary>
        public static void Spacing(SurveyCamera c, double heightM, bool camForward, double overlapPct, double sidelapPct, out double lane, out double shot)
        {
            double w, h, g;
            Footprint(c, heightM, out w, out h, out g);
            camForward |= c.Oblique;                        // a gimbal picture is upright: its height lies along the track
            var along = camForward ? h : w;
            var across = camForward ? w : h;
            shot = (1 - overlapPct / 100) * along;
            lane = (1 - sidelapPct / 100) * across;
        }

        // ------------------------------------------------------------------ geometry helpers

        internal static void Metres(double lat0, out double perLat, out double perLon)
        {
            // WGS84 metres per degree at this latitude
            double p = lat0 * D2R, s = Math.Sin(p), q = 1 - 0.00669437999014 * s * s, a = 6378137.0;
            perLat = a * (1 - 0.00669437999014) / (q * Math.Sqrt(q)) * D2R;
            perLon = a / Math.Sqrt(q) * Math.Cos(p) * D2R;
        }

        internal static double Dist(double la1, double lo1, double la2, double lo2)
        {
            double my, mx;
            Metres((la1 + la2) / 2, out my, out mx);
            var dx = (lo2 - lo1) * mx;
            var dy = (la2 - la1) * my;
            return Math.Sqrt(dx * dx + dy * dy);
        }

        internal static double Bearing(double la1, double lo1, double la2, double lo2)
        {
            double my, mx;
            Metres((la1 + la2) / 2, out my, out mx);
            return (Math.Atan2((lo2 - lo1) * mx, (la2 - la1) * my) / D2R + 360) % 360;
        }

        /// <summary>Bearing of the longest side (0..180): lanes along it need the fewest turns.</summary>
        public static double LongestSide(IList<double[]> area)
        {
            double best = -1, ang = 0;
            for (int i = 0; i < area.Count; i++)
            {
                var a = area[i];
                var b = area[(i + 1) % area.Count];
                var d = Dist(a[0], a[1], b[0], b[1]);
                if (d > best)
                {
                    best = d;
                    ang = Bearing(a[0], a[1], b[0], b[1]);
                }
            }

            return ang % 180;
        }

        public static double AreaM2(IList<double[]> area)
        {
            if (area.Count < 3)
                return 0;
            double my, mx;
            Metres(area.Average(p => p[0]), out my, out mx);
            double s = 0;
            for (int i = 0, j = area.Count - 1; i < area.Count; j = i++)
                s += ((area[j][1] - area[0][1]) * (area[i][0] - area[0][0]) - (area[i][1] - area[0][1]) * (area[j][0] - area[0][0])) * mx * my;
            return Math.Abs(s / 2);
        }

        private static double Length(IList<SurveyPoint> t)
        {
            double s = 0;
            for (int i = 1; i < t.Count; i++)
                s += Dist(t[i - 1].Lat, t[i - 1].Lon, t[i].Lat, t[i].Lon);
            return s;
        }

        // ------------------------------------------------------------------ build

        /// <summary>
        /// Height above the ground the camera geometry is worked out for. Above home and above terrain use the altitude
        /// as given (as Mission Planner does); AMSL takes off the mean ground of the area. Null: that ground is not known yet.
        /// </summary>
        public static double? PlanHeight(SurveyOptions o, IList<double[]> area, Func<double, double, double?> ground)
        {
            if (o.Frame != 0)
                return o.Alt;
            double s = 0;
            foreach (var p in area)
            {
                var g = ground == null ? null : ground(p[0], p[1]);
                if (!g.HasValue)
                    return null;
                s += g.Value;
            }

            return o.Alt - s / area.Count;
        }

        /// <param name="area">Corners [lat, lon] of the area, or the points of the corridor's centre line.</param>
        /// <param name="home">[lat, lon] or null.</param>
        /// <param name="heightM">From <see cref="PlanHeight"/>.</param>
        public static SurveyResult Build(IList<double[]> area, SurveyOptions o, double[] home, double heightM)
        {
            var r = new SurveyResult { PlanHeightM = heightM };
            area = Clean(area, o.Pattern != "corridor");
            if (o.Pattern == "corridor" ? area.Count < 2 : area.Count < 3)
                return Fail(r, o.Pattern == "corridor" ? "A corridor needs at least 2 points" : "The area needs at least 3 corners");
            if (area.Any(p => Math.Abs(p[0]) > 80 || Math.Abs(p[1]) > 180) || area.Max(p => p[1]) - area.Min(p => p[1]) > 2 || area.Max(p => p[0]) - area.Min(p => p[0]) > 2)
                return Fail(r, "The area is too large or too close to a pole");
            if (heightM < 1)
                return Fail(r, "The survey altitude is at or below the ground of the area");

            double lane = o.LaneM, shot = o.ShotM;
            if (o.Camera != null)
            {
                Footprint(o.Camera, heightM, out r.FootW, out r.FootH, out r.GsdCm);
                if (!o.ManualSpacing)
                    Spacing(o.Camera, heightM, o.CamForward, o.Overlap, o.Sidelap, out lane, out shot);
            }

            lane = Math.Max(0.3, lane);
            if (shot > 0)
                shot = Math.Max(0.1, shot);
            r.LaneM = lane;
            r.ShotM = shot;
            if ((o.Trigger == "dist" || o.Trigger == "digicam" || o.Trigger == "repeat") && shot <= 0)
                return Fail(r, "Give the distance between photos, or choose a camera");
            r.Angle = o.Angle ?? (o.Pattern == "corridor" ? 0 : LongestSide(area));

            // refuse what would hang the planner before generating it
            double my, mx;
            Metres(area[0][0], out my, out mx);
            var w = (area.Max(p => p[1]) - area.Min(p => p[1])) * mx;
            var h = (area.Max(p => p[0]) - area.Min(p => p[0])) * my;
            var diag = Math.Sqrt(w * w + h * h);
            double centre = 0;
            for (int i = 1; i < area.Count; i++)
                centre += Dist(area[i - 1][0], area[i - 1][1], area[i][0], area[i][1]);
            var lanes = o.Pattern == "corridor" ? o.CorridorW / lane + 1 : diag / lane + 2;
            var size = o.Pattern == "corridor" ? centre * (o.CorridorW + lane) : AreaM2(area) * (o.Pattern == "cross" ? 2 : 1);
            if (lanes > MaxLanes || (shot > 0 && size / lane / shot > MaxShots))
                return Fail(r, "Too many lanes or photos for this area: fly higher, lower the overlap or draw a smaller area");

            var track = o.Pattern == "corridor" ? Corridor(area, o, home, lane, shot) : FromGrid(area, o, home, lane, shot, r.Angle);
            if (track.Count == 0)
                return Fail(r, "No lane fits inside this area: lower the lane spacing or turn the angle");

            if (o.Camera != null && o.Camera.Oblique)
            {
                if (o.Pattern == "spiral")
                    return Fail(r, "A spiral needs the camera straight down: set the camera angle to -90");
                ShiftBack(track, NearM(o.Camera, heightM));
            }

            Headings(track);
            r.AreaM2 = o.Pattern == "corridor" ? centre * o.CorridorW : AreaM2(area);
            r.Parts = SplitParts(track, o.Split);
            if (r.Parts.Count < o.Split)
                return Fail(r, "Only " + r.Parts.Count + " part" + (r.Parts.Count == 1 ? "" : "s") + " possible: the survey has " + r.Parts.Count + " lane" + (r.Parts.Count == 1 ? "" : "s"));
            r.Track = r.Parts[o.Part - 1];
            r.LengthM = Length(r.Track);
            r.Lanes = o.Pattern == "spiral" ? Math.Max(1, (int)Math.Round(r.LengthM / Math.Max(1, Length(Ring(area))))) : r.Track.Count(p => p.Tag == "S");
            r.Shots = shot <= 0 || o.Trigger == "none" ? 0 : o.Pattern == "spiral" ? (int)(r.LengthM / shot) + 1 : r.Track.Count(p => p.Tag == "M");
            r.Items = ToItems(r.Track, o, shot);
            return r;
        }

        private static SurveyResult Fail(SurveyResult r, string why)
        {
            r.Error = why;
            return r;
        }

        private static List<SurveyPoint> Ring(IList<double[]> area)
        {
            return area.Concat(new[] { area[0] }).Select(p => new SurveyPoint { Lat = p[0], Lon = p[1] }).ToList();
        }

        /// <summary>Drops repeated points, which have no direction.</summary>
        private static List<double[]> Clean(IList<double[]> area, bool ring)
        {
            var l = new List<double[]>();
            foreach (var p in area ?? new List<double[]>())
                if (p != null && p.Length >= 2 && (l.Count == 0 || Dist(l[l.Count - 1][0], l[l.Count - 1][1], p[0], p[1]) > 0.05))
                    l.Add(p);
            while (ring && l.Count > 1 && Dist(l[0][0], l[0][1], l[l.Count - 1][0], l[l.Count - 1][1]) <= 0.05)
                l.RemoveAt(l.Count - 1);
            return l;
        }

        /// <summary>
        /// Moves every lane back along its own direction: a camera that looks ahead sees the start of a lane before the
        /// aircraft is over it, and its end is covered that much earlier.
        /// </summary>
        internal static void ShiftBack(List<SurveyPoint> track, double m)
        {
            if (m <= 0)
                return;
            for (int i = 0; i < track.Count; i++)
            {
                if (track[i].Tag != "S")
                    continue;
                var z = i;
                while (z < track.Count - 1 && track[z].Tag != "E")
                    z++;
                // each point along its own leg: a corridor lane has bends
                var dy = new double[z - i + 1];
                var dx = new double[z - i + 1];
                double my, mx;
                Metres(track[i].Lat, out my, out mx);
                for (int k = i; k <= z; k++)
                {
                    int a = k, b = k;
                    while (b < z && Dist(track[a].Lat, track[a].Lon, track[b].Lat, track[b].Lon) < 0.5)
                        b++;
                    while (a > i && Dist(track[a].Lat, track[a].Lon, track[b].Lat, track[b].Lon) < 0.5)
                        a--;
                    var brg = Bearing(track[a].Lat, track[a].Lon, track[b].Lat, track[b].Lon) * D2R;
                    dy[k - i] = -m * Math.Cos(brg) / my;
                    dx[k - i] = -m * Math.Sin(brg) / mx;
                }

                for (int k = i; k <= z; k++)
                {
                    track[k].Lat += dy[k - i];
                    track[k].Lon += dx[k - i];
                }

                i = z;
            }
        }

        private static void Headings(List<SurveyPoint> t)
        {
            for (int i = 0; i < t.Count; i++)
            {
                int a = i > 0 ? i - 1 : i, b = i;
                while (b < t.Count - 1 && Dist(t[a].Lat, t[a].Lon, t[b].Lat, t[b].Lon) < 0.01)
                    b++;
                t[i].Hdg = Bearing(t[a].Lat, t[a].Lon, t[b].Lat, t[b].Lon);
            }
        }

        /// <summary>
        /// Mission Planner's grid or spiral, run on the central meridian of the area's UTM zone: moving an area along its
        /// parallel changes nothing on the ellipsoid, and there grid north is true north.
        /// </summary>
        private static List<SurveyPoint> FromGrid(IList<double[]> area, SurveyOptions o, double[] home, double lane, double shot, double angle)
        {
            double latC = area.Average(p => p[0]), lonC = area.Average(p => p[1]);
            var zone = Math.Max(1, Math.Min(60, (int)((lonC + 186.0) / 6.0)));
            var shift = zone * 6 - 183 - lonC;
            var poly = area.Select(p => new PointLatLngAlt(p[0], p[1] + shift)).ToList();

            // the corner nearest to home: home itself may lie in another zone
            var start = Utilities.Grid.StartPosition.Point;
            var corner = poly[Math.Min(o.StartPoint, poly.Count) - 1];
            switch (o.StartFrom)
            {
                case "bl": start = Utilities.Grid.StartPosition.BottomLeft; break;
                case "tl": start = Utilities.Grid.StartPosition.TopLeft; break;
                case "br": start = Utilities.Grid.StartPosition.BottomRight; break;
                case "tr": start = Utilities.Grid.StartPosition.TopRight; break;
                case "home":
                    if (home != null)
                        corner = poly[Enumerable.Range(0, area.Count).OrderBy(i => Dist(home[0], home[1], area[i][0], area[i][1])).First()];
                    else
                        corner = poly[0];
                    break;
            }

            List<PointLatLngAlt> pts;
            lock (GridLock)
            {
                var keep = Utilities.Grid.StartPointLatLngAlt;
                try
                {
                    Utilities.Grid.StartPointLatLngAlt = corner;
                    if (o.Pattern == "spiral")
                    {
                        pts = Utilities.Grid.CreateRotary(poly, o.Alt, lane, 0, angle, 0, 0, start, false, 0, 0, corner,
                            o.ClockwiseLaps, o.MatchPerimeter, o.Laps > 0 ? o.Laps : MaxLanes);
                    }
                    else
                    {
                        pts = Utilities.Grid.CreateGrid(poly, o.Alt, lane, shot, angle, o.Overshoot1, o.Overshoot2, start, false,
                            (float)o.MinLaneSep, (float)o.LeadIn1, (float)o.LeadIn2, corner, o.OptimiseDistance);
                        if (o.Pattern == "cross" && pts.Count > 0)
                        {
                            Utilities.Grid.StartPointLatLngAlt = pts[pts.Count - 1];
                            pts.AddRange(Utilities.Grid.CreateGrid(poly, o.Alt, lane, shot, angle + 90, o.Overshoot1, o.Overshoot2,
                                Utilities.Grid.StartPosition.Point, false, (float)o.MinLaneSep, (float)o.LeadIn1, (float)o.LeadIn2, corner, o.OptimiseDistance));
                        }
                    }
                }
                finally
                {
                    Utilities.Grid.StartPointLatLngAlt = keep;
                }
            }

            var track = pts.Select(p => new SurveyPoint { Lat = p.Lat, Lon = p.Lng - shift, Tag = p.Tag }).ToList();
            if (o.Pattern == "spiral" && track.Count > 1)
            {
                // one continuous track: a start, plain turning points, an end
                for (int i = 0; i < track.Count; i++)
                    track[i].Tag = i == 0 ? "S" : i == track.Count - 1 ? "E" : "C";
            }

            return track;
        }

        /// <summary>Lanes parallel to a centre line, flown there and back, with mitred bends.</summary>
        private static List<SurveyPoint> Corridor(IList<double[]> line, SurveyOptions o, double[] home, double lane, double shot)
        {
            double my, mx, la0 = line[0][0], lo0 = line[0][1];
            Metres(line.Average(p => p[0]), out my, out mx);
            var c = line.Select(p => new[] { (p[1] - lo0) * mx, (p[0] - la0) * my }).ToList();
            var fromEnd = o.StartFrom == "home" && home != null
                ? Dist(home[0], home[1], line[line.Count - 1][0], line[line.Count - 1][1]) < Dist(home[0], home[1], line[0][0], line[0][1])
                : o.StartFrom == "point" && o.StartPoint >= line.Count;
            if (fromEnd)
                c.Reverse();

            var side = (int)(o.CorridorW / lane / 2);          // as Mission Planner: a lane on the centre line and these on each side
            var outp = new List<SurveyPoint>();
            Action<double[], string> add = (p, tag) => outp.Add(new SurveyPoint { Lat = la0 + p[1] / my, Lon = lo0 + p[0] / mx, Tag = tag });
            for (int k = -side, n = 0; k <= side; k++, n++)
            {
                var pts = Offset(c, k * lane);
                double lead = o.LeadIn1, over = o.Overshoot1;
                if (n % 2 == 1)
                {
                    pts.Reverse();
                    lead = o.LeadIn2;
                    over = o.Overshoot2;
                }

                var a = pts[0];
                var z = pts[pts.Count - 1];
                var s = Extend(pts[1], a, lead);
                var e = Extend(pts[pts.Count - 2], z, over);
                add(s, "S");
                add(lead < 0 ? s : a, "SM");
                var along = 0.0;
                var next = shot;
                for (int i = 1; i < pts.Count; i++)
                {
                    double dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1], len = Math.Sqrt(dx * dx + dy * dy);
                    for (; shot > 0 && next < along + len; next += shot)
                    {
                        var f = (next - along) / len;
                        add(new[] { pts[i - 1][0] + dx * f, pts[i - 1][1] + dy * f }, "M");
                    }

                    along += len;
                    if (i < pts.Count - 1)
                        add(pts[i], "C");
                }

                add(over < 0 ? e : z, "ME");
                add(e, "E");
            }

            return outp;
        }

        private static double[] Extend(double[] from, double[] to, double by)
        {
            double dx = to[0] - from[0], dy = to[1] - from[1], len = Math.Sqrt(dx * dx + dy * dy);
            if (len < 1e-6)
                return to;
            by = Math.Max(by, -len * 0.9);      // a negative value shortens the leg, never past its other end
            return new[] { to[0] + dx / len * by, to[1] + dy / len * by };
        }

        /// <summary>A line moved sideways (right of its direction when positive).</summary>
        private static List<double[]> Offset(IList<double[]> c, double d)
        {
            var r = new List<double[]>();
            if (Math.Abs(d) < 1e-9)
                return c.Select(p => new[] { p[0], p[1] }).ToList();
            for (int i = 0; i < c.Count; i++)
            {
                double[] n1 = i > 0 ? Normal(c[i - 1], c[i]) : null, n2 = i < c.Count - 1 ? Normal(c[i], c[i + 1]) : null;
                if (n1 == null || n2 == null)
                {
                    var n = n1 ?? n2;
                    r.Add(new[] { c[i][0] + n[0] * d, c[i][1] + n[1] * d });
                    continue;
                }

                // mitre: along the half-angle normal; cut square when the bend is so sharp the corner would run away
                double hx = n1[0] + n2[0], hy = n1[1] + n2[1], k = 1 + n1[0] * n2[0] + n1[1] * n2[1];
                if (k > 0.25)
                    r.Add(new[] { c[i][0] + hx / k * d, c[i][1] + hy / k * d });
                else
                {
                    r.Add(new[] { c[i][0] + n1[0] * d, c[i][1] + n1[1] * d });
                    r.Add(new[] { c[i][0] + n2[0] * d, c[i][1] + n2[1] * d });
                }
            }

            return r;
        }

        private static double[] Normal(double[] a, double[] b)
        {
            double dx = b[0] - a[0], dy = b[1] - a[1], len = Math.Sqrt(dx * dx + dy * dy);
            return new[] { dy / len, -dx / len };
        }

        // ------------------------------------------------------------------ parts

        /// <summary>
        /// n parts of about equal length, cut only between lanes (a spiral: at a turning point, which both parts keep).
        /// Fewer than n when there are not enough lanes.
        /// </summary>
        public static List<List<SurveyPoint>> SplitParts(List<SurveyPoint> track, int n)
        {
            var parts = new List<List<SurveyPoint>>();
            if (n <= 1)
            {
                parts.Add(track);
                return parts;
            }

            var spiral = track.Count(p => p.Tag == "S") == 1 && track.All(p => p.Tag != "SM");
            // blocks that stay together
            var blocks = new List<List<SurveyPoint>>();
            if (spiral)
            {
                for (int i = 1; i < track.Count; i++)
                    blocks.Add(new List<SurveyPoint> { track[i - 1], track[i] });
            }
            else
            {
                foreach (var p in track)
                {
                    if (p.Tag == "S" || blocks.Count == 0)
                        blocks.Add(new List<SurveyPoint>());
                    blocks[blocks.Count - 1].Add(p);
                }
            }

            n = Math.Min(n, blocks.Count);
            var total = blocks.Sum(b => Length(b));
            double done = 0;
            for (int i = 0; i < blocks.Count; i++)
            {
                var len = Length(blocks[i]);
                var left = blocks.Count - i;
                var need = n - parts.Count;
                // a new part when this block's middle passes the next cut, or when the blocks left are only just enough
                if (parts.Count == 0 || (need > 0 && (left <= need || done + len / 2 > total * parts.Count / n)))
                    parts.Add(new List<SurveyPoint>());
                var part = parts[parts.Count - 1];
                foreach (var p in blocks[i])
                    if (!spiral || part.Count == 0 || !ReferenceEquals(part[part.Count - 1], p))
                        part.Add(p);
                done += len;
            }

            if (spiral)
            {
                foreach (var part in parts)
                    for (int i = 0; i < part.Count; i++)
                        part[i] = new SurveyPoint { Lat = part[i].Lat, Lon = part[i].Lon, Hdg = part[i].Hdg, Tag = i == 0 ? "S" : i == part.Count - 1 ? "E" : "C" };
            }

            return parts;
        }

        // ------------------------------------------------------------------ mission items

        internal static JObject Item(int cmd, int frame, double lat, double lon, double alt, double p1 = 0, double p2 = 0, double p3 = 0, double p4 = 0)
        {
            return new JObject
            {
                ["cmd"] = cmd, ["frame"] = frame, ["lat"] = Math.Round(lat, 7), ["lon"] = Math.Round(lon, 7), ["alt"] = Math.Round(alt, 2),
                ["p1"] = Math.Round(p1, 2), ["p2"] = Math.Round(p2, 2), ["p3"] = Math.Round(p3, 2), ["p4"] = Math.Round(p4, 2)
            };
        }

        /// <summary>PLAN items for a track, in the order GridUI's Accept writes them.</summary>
        public static JArray ToItems(IList<SurveyPoint> track, SurveyOptions o, double shotM)
        {
            var items = new JArray();
            Action<int, double, double, double, double> cmd = (c, p1, p2, p3, p4) => items.Add(Item(c, 3, 0, 0, 0, p1, p2, p3, p4));
            SurveyPoint last = null;
            Action<SurveyPoint> wp = p =>
            {
                if (last != null && Math.Abs(last.Lat - p.Lat) < 1e-8 && Math.Abs(last.Lon - p.Lon) < 1e-8)
                    return;                                             // S and SM, ME and E coincide without lead-in or overshoot
                if (o.HeadingHold.HasValue)
                    cmd(115, o.HeadingHold.Value, 0, 0, 0);             // CONDITION_YAW: Copter forgets it at each waypoint
                var spline = o.Delay <= 0 && o.Spline && (p.Tag == "S" || p.Tag == "SM");
                items.Add(Item(spline ? 82 : 16, o.Frame, p.Lat, p.Lon, o.Alt, o.Delay));
                last = p;
            };

            // a spiral or a track without trigger points cannot switch per lane
            var perLane = o.BreakStarts && track.Any(p => p.Tag == "SM");
            if (o.UseSpeed)
                cmd(178, o.SpeedType, o.Speed, -1, 0);
            if (o.Camera != null && o.Camera.Gimbal)
            {
                // DO_MOUNT_CONTROL: pitch, roll, yaw relative to the nose; param 7 (in the altitude field) 2 = MAVLink targeting
                items.Add(Item(205, 3, 0, 0, 2, -o.Camera.TiltDeg));
            }

            var started = false;
            foreach (var p in track)
            {
                switch (p.Tag)
                {
                    case "S":
                    case "E":
                    case "C":
                        wp(p);
                        break;
                    case "M":
                        if (o.Trigger == "digicam")
                        {
                            wp(p);
                            items.Add(Digicam());
                        }
                        else if (o.Trigger == "repeat" && !perLane)
                        {
                            wp(p);
                            cmd(184, o.RepServo, o.RepPwm, 1, o.RepCycle);
                        }

                        continue;
                }

                if (o.Trigger == "dist")
                {
                    if (perLane ? p.Tag == "SM" : !started)
                    {
                        wp(p);
                        cmd(206, shotM, 0, 1, 0);
                        started = true;
                    }
                    else if (p.Tag == "ME")
                    {
                        wp(p);
                        if (perLane)
                            cmd(206, 0, 0, 1, 0);
                    }
                }
                else if (o.Trigger == "repeat" && perLane && (p.Tag == "SM" || p.Tag == "ME"))
                {
                    wp(p);
                    cmd(184, o.RepServo, o.RepPwm, p.Tag == "SM" ? 999 : 0, o.RepCycle);
                }
                else if (o.Trigger == "servo" && (p.Tag == "SM" || p.Tag == "ME"))
                {
                    wp(p);
                    cmd(183, o.SetServo, p.Tag == "SM" ? o.SetLow : o.SetHigh, 0, 0);
                }
            }

            // never leave the camera firing on the way home (the per-lane trigger is already off)
            if (o.Trigger == "dist" && !perLane)
                cmd(206, 0, 0, 1, 0);
            if (o.UseSpeed && o.RestoreSpeed > 0)
                cmd(178, o.SpeedType, o.RestoreSpeed, -1, 0);
            return items;
        }

        /// <summary>DO_DIGICAM_CONTROL with the shutter (param 5) pressed. Param 5 travels in the latitude field; this command has no position.</summary>
        private static JObject Digicam()
        {
            return Item(203, 3, 1, 0, 0, 1);
        }

        // ------------------------------------------------------------------ terrain

        /// <summary>
        /// Ground under the track, and what it does to the photos: over high ground the camera is closer, so each photo
        /// covers less and the overlaps shrink; over low ground the resolution drops.
        /// </summary>
        public static void Terrain(SurveyResult r, SurveyOptions o, double? homeAmsl, Func<double, double, double?> ground)
        {
            if (r.Error != null || ground == null || r.Track.Count == 0)
                return;
            double gMin = double.MaxValue, gMax = double.MinValue, hMin = double.MaxValue, hMax = double.MinValue;
            var pts = new List<double[]>();
            for (int i = 0; i < r.Track.Count; i++)
            {
                var b = r.Track[i];
                pts.Add(new[] { b.Lat, b.Lon });
                if (i == 0)
                    continue;
                var a = r.Track[i - 1];
                var n = (int)(Dist(a.Lat, a.Lon, b.Lat, b.Lon) / 60);      // SRTM cells are 30-90 m
                for (int k = 1; k <= n; k++)
                    pts.Add(new[] { a.Lat + (b.Lat - a.Lat) * k / (n + 1), a.Lon + (b.Lon - a.Lon) * k / (n + 1) });
            }

            var step = Math.Max(1, (int)Math.Ceiling(pts.Count / 4000.0));
            for (int i = 0; i < pts.Count; i += step)
            {
                var g = ground(pts[i][0], pts[i][1]);
                if (!g.HasValue)
                {
                    r.TerrainMissing = true;
                    continue;
                }

                gMin = Math.Min(gMin, g.Value);
                gMax = Math.Max(gMax, g.Value);
                double? agl = o.Frame == 10 ? o.Alt : o.Frame == 0 ? o.Alt - g.Value : homeAmsl.HasValue ? homeAmsl.Value + o.Alt - g.Value : (double?)null;
                if (!agl.HasValue)
                    continue;
                hMin = Math.Min(hMin, agl.Value);
                hMax = Math.Max(hMax, agl.Value);
            }

            if (gMax < gMin)
                return;
            r.GroundMin = gMin;
            r.GroundMax = gMax;
            if (hMax < hMin)
                return;
            r.AglMin = hMin;
            r.AglMax = hMax;
            if (o.Camera == null)
                return;
            double w, h, gsd;
            Footprint(o.Camera, Math.Max(0.1, hMin), out w, out h, out gsd);
            var top = o.CamForward || o.Camera.Oblique;
            double across = top ? w : h, along = top ? h : w;
            r.SidelapMin = Math.Max(-100, (1 - r.LaneM / across) * 100);
            if (r.ShotM > 0)
                r.OverlapMin = Math.Max(-100, (1 - r.ShotM / along) * 100);
            Footprint(o.Camera, Math.Max(0.1, hMax), out w, out h, out gsd);
            r.GsdMaxCm = gsd;
        }

        // ------------------------------------------------------------------ reply

        private static JToken R(double? v, int d)
        {
            return v.HasValue ? Math.Round(v.Value, d) : (JToken)null;
        }

        /// <summary>The answer to the page: the items to add, the track and photos to draw, and Mission Planner's statistics.</summary>
        public static JObject ToJson(SurveyResult r, int maxShots = 4000)
        {
            var o = new JObject { ["ok"] = r.Error == null, ["why"] = r.Error };
            if (r.Error != null)
                return o;
            var shots = r.Track.Where(p => p.Tag == "M").ToList();
            o["items"] = r.Items;
            o["track"] = new JArray(r.Track.Where(p => p.Tag != "M").Select(p => new JArray(Math.Round(p.Lat, 7), Math.Round(p.Lon, 7), p.Tag)));
            o["shots"] = new JArray(shots.Take(maxShots).Select(p => new JArray(Math.Round(p.Lat, 7), Math.Round(p.Lon, 7), Math.Round(p.Hdg, 1))));
            o["others"] = new JArray(r.Parts.Where(t => !ReferenceEquals(t, r.Track))
                .Select(t => new JArray(t.Where(p => p.Tag != "M").Select(p => new JArray(Math.Round(p.Lat, 7), Math.Round(p.Lon, 7))))));
            o["stats"] = new JObject
            {
                ["angle"] = Math.Round(r.Angle, 1), ["laneM"] = Math.Round(r.LaneM, 2), ["shotM"] = Math.Round(r.ShotM, 2),
                ["footW"] = Math.Round(r.FootW, 1), ["footH"] = Math.Round(r.FootH, 1), ["gsdCm"] = Math.Round(r.GsdCm, 3),
                ["areaM2"] = Math.Round(r.AreaM2), ["lengthM"] = Math.Round(r.LengthM, 1), ["lanes"] = r.Lanes, ["shots"] = r.Shots,
                ["heightM"] = Math.Round(r.PlanHeightM, 1),
                ["groundMin"] = R(r.GroundMin, 0), ["groundMax"] = R(r.GroundMax, 0), ["aglMin"] = R(r.AglMin, 0), ["aglMax"] = R(r.AglMax, 0),
                ["overlapMin"] = R(r.OverlapMin, 0), ["sidelapMin"] = R(r.SidelapMin, 0), ["gsdMaxCm"] = R(r.GsdMaxCm, 3),
                ["terrainMissing"] = r.TerrainMissing
            };
            return o;
        }
    }
}
