using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    public enum JohnsonTask
    {
        Detection = 0,
        Orientation = 1,
        Recognition = 2,
        Identification = 3
    }

    /// <summary>
    /// Johnson criteria: cycles across the target's critical dimension that give a 50 % chance of each task (N50), and the target
    /// transfer probability function for other chances. 2 pixels per cycle by default (configurable: real sensors often need
    /// 2.5–3). Geometry only: no contrast, atmosphere, blur or optics.
    /// </summary>
    public static class Johnson
    {
        private static readonly double[] N50s = { 1.0, 1.4, 4.0, 6.4 };

        public static double N50(JohnsonTask t)
        {
            return N50s[(int)t];
        }

        /// <summary>TTPF: P = (N/N50)^E / (1 + (N/N50)^E), E = 2.7 + 0.7·N/N50.</summary>
        public static double Probability(double ratio)
        {
            if (ratio <= 0)
                return 0;
            var x = Math.Pow(ratio, 2.7 + 0.7 * ratio);
            return x / (1 + x);
        }

        /// <summary>N/N50 for a probability (0.05–0.99), by bisection on <see cref="Probability"/>.</summary>
        public static double Factor(double p)
        {
            p = Math.Max(0.05, Math.Min(0.99, p));
            double lo = 0.05, hi = 6;
            for (int i = 0; i < 60; i++)
            {
                var m = (lo + hi) / 2;
                if (Probability(m) < p)
                    lo = m;
                else
                    hi = m;
            }

            return (lo + hi) / 2;
        }

        /// <summary>Critical dimension seen from above: √(length × width).</summary>
        public static double CriticalDim(double lengthM, double widthM)
        {
            return Math.Sqrt(Math.Max(0, lengthM) * Math.Max(0, widthM));
        }

        public static double PixelsNeeded(JohnsonTask t, double p, double pxPerCycle = 2)
        {
            return pxPerCycle * N50(t) * Factor(p);
        }

        /// <summary>The coarsest ground resolution (m per pixel) that still gives the task at that chance.</summary>
        public static double MaxGsdM(double lengthM, double widthM, JohnsonTask t, double p, double pxPerCycle = 2)
        {
            return CriticalDim(lengthM, widthM) / PixelsNeeded(t, p, pxPerCycle);
        }
    }

    /// <summary>Patrol settings from the page. Index 0..2 of the per-level arrays are P1..P3.</summary>
    public sealed class PatrolOptions
    {
        public double TargetL = 5, TargetW = 3, PxPerCycle = 2;
        public JohnsonTask[] Task = { JohnsonTask.Recognition, JohnsonTask.Detection, JohnsonTask.Detection };
        public double[] Prob = { 0.8, 0.9, 0.9 };
        public double[] RevisitMin = { 10, 20, 40 };
        public int DefaultLevel = 3;
        public double GridM = 100;
        public double SwapMin = 15;
        public double OverlapPct = 10;
        public double MaxAltM = 1000;

        public static PatrolOptions FromJson(JObject o)
        {
            var r = new PatrolOptions();
            if (o == null)
                return r;
            Func<string, double, double, double, double> num = (k, d, lo, hi) =>
            {
                var t = o[k];
                if (t == null || (t.Type != JTokenType.Integer && t.Type != JTokenType.Float))
                    return d;
                var v = t.Value<double>();
                return double.IsNaN(v) ? d : Math.Max(lo, Math.Min(hi, v));
            };
            r.TargetL = num("targetL", r.TargetL, 0.1, 500);
            r.TargetW = num("targetW", r.TargetW, 0.1, 500);
            r.PxPerCycle = num("pxPerCycle", r.PxPerCycle, 1, 6);
            var g = num("gridM", 100, 100, 500);
            r.GridM = g < 200 ? 100 : g < 400 ? 300 : 500;          // decision 18 Dec: 100, 300 or 500 m squares
            r.SwapMin = num("swapMin", r.SwapMin, 0, 240);
            r.OverlapPct = num("overlap", r.OverlapPct, 0, 60);
            r.MaxAltM = num("maxAltM", r.MaxAltM, 20, 5000);
            r.DefaultLevel = (int)num("defaultLevel", 3, 1, 3);
            var lv = o["levels"] as JArray;
            if (lv != null)
                for (int i = 0; i < 3 && i < lv.Count; i++)
                {
                    var l = lv[i] as JObject;
                    if (l == null)
                        continue;
                    var task = (string)l["task"];
                    JohnsonTask jt;
                    if (task != null && Enum.TryParse(task, true, out jt))
                        r.Task[i] = jt;
                    var p = l.Value<double?>("prob");
                    if (p.HasValue && p.Value > 0.04 && p.Value < 1)
                        r.Prob[i] = p.Value;
                    var m = l.Value<double?>("revisitMin");
                    if (m.HasValue && m.Value >= 1 && m.Value <= 1440)
                        r.RevisitMin[i] = m.Value;
                }

            return r;
        }

        public double MaxGsdM(int level)
        {
            var i = Math.Max(1, Math.Min(3, level)) - 1;
            return Johnson.MaxGsdM(TargetL, TargetW, Task[i], Prob[i], PxPerCycle);
        }
    }

    public sealed class PriorityArea
    {
        public List<double[]> Points = new List<double[]>();
        public int Level = 1;
    }

    /// <summary>A vehicle's part of the patrol: its cell and loop, or why it is a relief or left out.</summary>
    public sealed class PatrolCell
    {
        public FleetSurveyVehicle V;
        public int Level;                 // the highest priority in the cell (1 = P1)
        public double GsdM, LoopSec, OnStationSec, TurnaroundSec, CentreLat, CentreLon;
        internal double From, To, Alt, Lane;
        public int Airframes;             // in the air and on the ground to keep the cell covered
        public List<int> Levels = new List<int>();
        public List<PatrolRelief> Reliefs = new List<PatrolRelief>();
    }

    public sealed class PatrolRelief
    {
        public string Key, Name;
        public double OnStationSec, LoopSec;
    }

    public sealed class PatrolResult
    {
        public FleetSurveyResult R = new FleetSurveyResult();
        public List<PatrolCell> Cells = new List<PatrolCell>();
        public double?[] Revisit = new double?[3];   // achieved, seconds, worst cell holding that level; null: no such ground
        public int AirframesNeeded, Fleet;
        public bool Shortfall;
        public List<string> Notes = new List<string>();
    }

    /// <summary>
    /// Fleet patrol, phase 1 (design `fleet-patrol-design.md`, decisions 18 Dec): continuous revisits of one area. The area is laid
    /// out in squares (100/300/500 m) that each carry a revisit time from the priority zone they lie in. Each aircraft takes a strip
    /// whose loop (every square once, closed so the last lane ends beside the first) meets the tightest revisit time in it, flown at
    /// the altitude its camera needs for the Johnson resolution of that priority; strips are sized so the worst ratio of loop time to
    /// revisit time is as small as the fleet allows. The number of cells is cut when the fleet cannot keep every cell covered
    /// through battery swaps; reliefs are the best-fit spare aircraft per cell. Not yet: a schedule inside a cell that visits P1
    /// squares more often than the rest (every square is seen once per loop), oblique far-edge resolution, viewshed. Pure.
    /// </summary>
    public static class FleetPatrol
    {
        private const double D2R = Math.PI / 180;
        private const double Pace = 0.85;       // ground speed while patrolling, against cruise

        private sealed class Square
        {
            public double U, V, Area;
            public int Level, Col;
        }

        /// <summary>Altitude above the ground that gives this resolution at the picture centre, as the fleet survey works it out.</summary>
        private static double AltFor(SurveyCamera c, double gsdM)
        {
            return gsdM * c.ImageH * c.FocalMm / c.SensorH * Math.Sin(c.TiltDeg * D2R);
        }

        private static bool Inside(IList<double[]> poly, double la, double lo)
        {
            bool inside = false;
            for (int i = 0, j = poly.Count - 1; i < poly.Count; j = i++)
                if ((poly[i][0] > la) != (poly[j][0] > la) && lo < (poly[j][1] - poly[i][1]) * (la - poly[i][0]) / (poly[j][0] - poly[i][0]) + poly[i][1])
                    inside = !inside;
            return inside;
        }

        /// <summary>Lane gap, sweep rate (m²/s) and altitude of a vehicle for the strictest level it must serve; null when it cannot.</summary>
        private static string Fit(FleetSurveyVehicle v, PatrolOptions po, int level, double minClearM, out double alt, out double lane, out double rate)
        {
            alt = lane = rate = 0;
            if (v.Airframe != "copter" && v.Airframe != "quad" && v.Airframe != "fw")
                return "not an aircraft";
            if (v.Camera == null || !v.Camera.Valid)
                return "no camera chosen";
            if (!(v.EnduranceMin > 0) || !(v.Cruise > 0.5))
                return "no endurance or cruise figure in its FLEET role";
            var g = po.MaxGsdM(level);
            alt = Math.Min(AltFor(v.Camera, g), Math.Min(po.MaxAltM, v.CeilingM ?? double.MaxValue));
            if (alt < minClearM)
                return "its camera needs " + Math.Round(alt) + " m for P" + level + ", below the " + Math.Round(minClearM) + " m clearance";
            double w, h, gs;
            SurveyGrid.Footprint(v.Camera, alt, out w, out h, out gs);
            lane = w * (1 - po.OverlapPct / 100);
            if (lane < 1)
                return "its picture is too narrow";
            rate = lane * v.Cruise * Pace;
            return null;
        }

        private static double TurnSec(FleetSurveyVehicle v, double lane)
        {
            if (v.Airframe == "copter")
                return 6;
            var r = v.Cruise * v.Cruise / (9.80665 * Math.Tan(Math.Max(10, Math.Min(70, v.BankDeg)) * D2R));
            return Math.PI * Math.Max(r, lane / 2) / v.Cruise;
        }

        /// <summary>The closed loop order: every second lane out, the others back, so the last lane ends beside the first.</summary>
        public static List<int> LoopOrder(int n)
        {
            var o = new List<int>();
            for (int i = 0; i < n; i += 2)
                o.Add(i);
            for (int i = (n % 2 == 0 ? n - 1 : n - 2); i >= 1; i -= 2)
                o.Add(i);
            return o;
        }

        public static PatrolResult Build(IList<double[]> area, IList<PriorityArea> prio, SurveyOptions so, PatrolOptions po, double gapSec,
            IList<FleetSurveyVehicle> fleet, double minClearM, double sepH, double sepV, Func<double, double, double?> ground)
        {
            var res = new PatrolResult { Fleet = fleet.Count };
            var r = res.R;
            r.Vehicles = fleet.ToList();
            if (area == null || area.Count < 3 || SurveyGrid.AreaM2(area) < 1)
                return Fail(res, "The area needs at least 3 corners");
            if (area.Max(p => p[1]) - area.Min(p => p[1]) > 2 || area.Max(p => p[0]) - area.Min(p => p[0]) > 2)
                return Fail(res, "The area is too large");
            r.AreaM2 = SurveyGrid.AreaM2(area);
            r.Angle = so.Angle ?? SurveyGrid.LongestSide(area);
            var pl = new FleetSurvey.Plane(area, r.Angle);
            prio = prio ?? new List<PriorityArea>();

            // 1. squares: the level of the zone their centre lies in (P1 wins), else the default
            var g = po.GridM;
            var sq = new List<Square>();
            double vMin = pl.P.Min(p => p[1]), vMax = pl.P.Max(p => p[1]);
            int cols = Math.Max(1, (int)Math.Ceiling((pl.B - pl.A) / g));
            if (cols * Math.Ceiling((vMax - vMin) / g) > 40000)
                return Fail(res, "Too many squares: choose 300 or 500 m squares, or a smaller area");
            for (int c = 0; c < cols; c++)
                for (double v = vMin + g / 2; v < vMax; v += g)
                {
                    var u = pl.A + (c + 0.5) * g;
                    var ll = pl.Back(u, v);
                    if (!Inside(area, ll[0], ll[1]))
                        continue;
                    var lvl = po.DefaultLevel;
                    foreach (var a in prio)
                        if (a.Points.Count >= 3 && a.Level < lvl && Inside(a.Points, ll[0], ll[1]))
                            lvl = a.Level;
                    sq.Add(new Square { U = u, V = v, Area = g * g, Level = lvl, Col = c });
                }

            if (sq.Count == 0)
                return Fail(res, "The area is smaller than one square: choose 100 m squares");
            var colLevel = new int[cols];
            var colArea = new double[cols];
            for (int c = 0; c < cols; c++)
                colLevel[c] = 4;
            foreach (var s in sq)
            {
                colLevel[s.Col] = Math.Min(colLevel[s.Col], s.Level);
                colArea[s.Col] += s.Area;
            }

            // 2. who can patrol at all (for the default level, the least they will be asked)
            var able = new List<FleetSurveyVehicle>();
            foreach (var v in fleet)
            {
                double a, l, rt;
                v.Used = false;
                v.Why = Fit(v, po, 3, minClearM, out a, out l, out rt);
                if (v.Why == null)
                {
                    v.UsableSec = v.EnduranceMin * 60 * (1 - Math.Max(0, Math.Min(90, v.ReservePct)) / 100);
                    able.Add(v);
                }
            }

            if (able.Count == 0)
                return Fail(res, "No vehicle can patrol: " + string.Join("; ", fleet.Select(v => v.Name + ", " + v.Why)));

            // 3. strips for the m fastest aircraft; fewer cells when the fleet cannot keep them all covered through battery swaps
            List<PatrolCell> best = null;
            int bestM = 0, lastM = 0;
            var byRate = able.OrderByDescending(v => RateAt(v, po, 3, minClearM)).ToList();
            for (int m = able.Count; m >= 1; m--)
            {
                var cells = Allocate(pl, byRate.Take(m).ToList(), po, cols, colLevel, colArea, minClearM);
                if (cells == null)
                    continue;
                lastM = m;
                foreach (var c in cells)
                    Sustain(c, area, po);
                var need = cells.Sum(c => c.Airframes > 0 ? c.Airframes : 999);   // a cell it cannot even reach counts as unsustainable
                if (best == null)
                {
                    best = cells;
                    bestM = m;
                }

                if (need <= able.Count)
                {
                    best = cells;
                    bestM = m;
                    break;
                }
            }

            // the strips were laid on the vehicles for every count tried: lay the chosen one again when it was not the last
            if (best != null && bestM != lastM)
            {
                best = Allocate(pl, byRate.Take(bestM).ToList(), po, cols, colLevel, colArea, minClearM);
                foreach (var c in best)
                    Sustain(c, area, po);
            }

            if (best == null)
                return Fail(res, "No share of the area works: try coarser squares, a lower task level or a lower chance");

            res.Cells = best;
            res.AirframesNeeded = best.Sum(c => c.Airframes);
            res.Shortfall = res.AirframesNeeded > able.Count || best.Any(c => c.Airframes <= 0);
            if (res.Shortfall)
                res.Notes.Add("The fleet cannot keep every cell covered through battery swaps: " + res.AirframesNeeded + " aircraft needed, " + able.Count + " able");

            // 4. reliefs: the spare aircraft with the longest time on station over each cell, tightest cells first
            var spare = able.Where(v => best.All(c => !ReferenceEquals(c.V, v))).ToList();
            foreach (var c in best.OrderByDescending(c => c.Airframes).ThenBy(c => c.Level))
            {
                for (int k = 1; k < c.Airframes && spare.Count > 0; k++)
                {
                    PatrolRelief pick = null;
                    FleetSurveyVehicle pv = null;
                    foreach (var s in spare)
                    {
                        double a, l, rt;
                        if (Fit(s, po, c.Level, minClearM, out a, out l, out rt) != null)
                            continue;
                        var on = OnStation(s, c.CentreLat, c.CentreLon);
                        if (on <= 0)
                            continue;
                        var loop = c.V.AreaM2 / rt;   // its own loop over the same cell, roughly (recomputed for it when it takes over)
                        if (pick == null || on > pick.OnStationSec)
                        {
                            pick = new PatrolRelief { Key = s.Key, Name = s.Name, OnStationSec = on, LoopSec = loop };
                            pv = s;
                        }
                    }

                    if (pick == null)
                        break;
                    c.Reliefs.Add(pick);
                    spare.Remove(pv);
                    pv.Why = "relief for " + c.V.Name;
                }
            }

            foreach (var v in spare)
                v.Why = v.Why ?? "spare: not needed for the cells or their reliefs";

            // 5. lanes, loops and missions
            foreach (var c in best)
            {
                var v = c.V;
                v.Used = true;
                v.Track = Loop(pl, v, out c.LoopSec, out v.Lanes);
                if (v.Track.Count == 0)
                {
                    v.Used = false;
                    v.Why = "no lane fits its strip";
                }
            }

            var used = best.Where(c => c.V.Used).ToList();
            var lso = new SurveyOptions { Frame = so.Frame == 10 ? 10 : 3, Trigger = "none", Delay = 0 };
            FleetSurvey.Transits(used.Select(c => c.V).ToList(), lso, minClearM, sepV, ground ?? ((a, b) => null));
            for (int i = 0; i < used.Count; i++)
            {
                var v = used[i].V;
                v.Slot = i;
                v.Items = LoopMission(v, lso);
                var route = new FleetRoute
                {
                    Key = v.Key, Name = v.Name, Airframe = v.Airframe, Cruise = v.Cruise, StartSec = i * gapSec,
                    HomeLat = v.HomeLat, HomeLon = v.HomeLon, HomeAmsl = v.HomeAmsl, Items = v.Items
                };
                var t = FleetSeparation.Fly(route, ground);
                r.Routes.Add(route);
                r.Tracks.Add(t);
                v.DurSec = t.Dur;
                r.EndSec = Math.Max(r.EndSec, route.StartSec + t.Dur);
                for (int k = 1; k < v.Track.Count; k++)
                    v.LengthM += SurveyGrid.Dist(v.Track[k - 1].Lat, v.Track[k - 1].Lon, v.Track[k].Lat, v.Track[k].Lon);
            }

            r.Conflicts = FleetSeparation.Check(r.Routes, r.Tracks, sepH, sepV);

            // 6. achieved revisit per level: the slowest loop among the cells holding that level
            for (int lv = 1; lv <= 3; lv++)
            {
                var hold = used.Where(c => c.Levels.Contains(lv)).ToList();
                res.Revisit[lv - 1] = hold.Count == 0 ? (double?)null : hold.Max(c => c.LoopSec);
            }

            for (int lv = 1; lv <= 3; lv++)
                if (res.Revisit[lv - 1].HasValue && res.Revisit[lv - 1].Value > po.RevisitMin[lv - 1] * 60)
                    res.Notes.Add("P" + lv + " is seen every " + Math.Round(res.Revisit[lv - 1].Value / 60) + " min, not every " + po.RevisitMin[lv - 1] + " min: more aircraft, a lower task level, or a smaller area");
            res.Notes.Add("Every square is seen once per loop; a loop that visits P1 squares more often than the rest is the next step.");
            return res;
        }

        private static PatrolResult Fail(PatrolResult res, string why)
        {
            res.R.Error = why;
            return res;
        }

        private static double RateAt(FleetSurveyVehicle v, PatrolOptions po, int level, double minClearM)
        {
            double a, l, rt;
            return Fit(v, po, level, minClearM, out a, out l, out rt) == null ? rt : 0;
        }

        /// <summary>
        /// Columns to vehicles, in order across the area: the smallest worst ratio of loop time to revisit time that lets the given
        /// vehicles take every column (bisection on that ratio, each vehicle filling its strip up to it). Null when it does not work.
        /// </summary>
        private static List<PatrolCell> Allocate(FleetSurvey.Plane pl, List<FleetSurveyVehicle> vs, PatrolOptions po, int cols, int[] lvl, double[] area, double minClearM)
        {
            List<PatrolCell> bestCells = null;
            double bestLoad = double.MaxValue;
            var orders = new List<List<FleetSurveyVehicle>> { vs, vs.AsEnumerable().Reverse().ToList() };
            foreach (var ord in orders)
            {
                double lo = 0, hi = 1e4;
                List<PatrolCell> got = null;
                for (int it = 0; it < 40; it++)
                {
                    var mid = (lo + hi) / 2;
                    var c = Greedy(pl, ord, po, cols, lvl, area, mid, minClearM);
                    if (c != null)
                    {
                        hi = mid;
                        got = c;
                    }
                    else
                        lo = mid;
                }

                if (got != null && hi < bestLoad)
                {
                    bestLoad = hi;
                    bestCells = got;
                }
            }

            if (bestCells == null)
                return null;
            foreach (var c in bestCells)
            {
                c.V.From = c.From;
                c.V.To = c.To;
                c.V.AltM = c.Alt;
                c.V.LaneM = c.Lane;
                c.V.ShotM = 0;
                c.V.Strip = pl.Clip(c.V.From, c.V.To);
                c.V.AreaM2 = SurveyGrid.AreaM2(c.V.Strip);
                var mid = pl.Back((c.V.From + c.V.To) / 2, (pl.P.Min(p => p[1]) + pl.P.Max(p => p[1])) / 2);
                if (c.V.Strip.Count >= 3)
                {
                    c.CentreLat = c.V.Strip.Average(p => p[0]);
                    c.CentreLon = c.V.Strip.Average(p => p[1]);
                }
                else
                {
                    c.CentreLat = mid[0];
                    c.CentreLon = mid[1];
                }
            }

            return bestCells;
        }

        private static List<PatrolCell> Greedy(FleetSurvey.Plane pl, List<FleetSurveyVehicle> ord, PatrolOptions po, int cols, int[] lvl, double[] area, double limit, double minClearM)
        {
            var cells = new List<PatrolCell>();
            var g = po.GridM;
            int c = 0;
            foreach (var v in ord)
            {
                if (c >= cols)
                    break;
                int start = c, level = 4;
                double sum = 0, alt = 0, lane = 0;
                var levels = new HashSet<int>();
                while (c < cols)
                {
                    var nl = Math.Min(level, lvl[c]);
                    var useLevel = nl > 3 ? 3 : nl;
                    double a2, l2, r2;
                    if (Fit(v, po, useLevel, minClearM, out a2, out l2, out r2) != null)
                        break;
                    var na = sum + area[c];
                    // turns: the distance lost at each lane end against the mean lane length of the strip
                    var laneLen = Math.Max(g, na / ((c - start + 1) * g));
                    var loop = na / r2 * (1 + TurnSec(v, l2) * v.Cruise * Pace / laneLen);
                    if (loop / (po.RevisitMin[useLevel - 1] * 60) > limit)
                        break;
                    level = nl;
                    sum = na;
                    alt = a2;
                    lane = l2;
                    if (lvl[c] <= 3)
                        levels.Add(lvl[c]);
                    c++;
                }

                if (c == start)
                    continue;   // cannot take even one column at this limit: it may still be a relief
                var top = level > 3 ? 3 : level;
                cells.Add(new PatrolCell
                {
                    V = v, Level = top, GsdM = po.MaxGsdM(top), Levels = levels.OrderBy(x => x).ToList(),
                    From = pl.A + start * g, To = Math.Min(pl.B, pl.A + c * g), Alt = Math.Round(alt, 1), Lane = lane
                });
            }

            return c >= cols ? cells : null;
        }

        private static double OnStation(FleetSurveyVehicle v, double lat, double lon)
        {
            var d = SurveyGrid.Dist(v.HomeLat, v.HomeLon, lat, lon);
            return v.UsableSec - 2 * d / Math.Max(1, v.Cruise) - FleetSurvey.TakeoffM / 2.5;
        }

        private static void Sustain(PatrolCell c, IList<double[]> area, PatrolOptions po)
        {
            var v = c.V;
            c.OnStationSec = OnStation(v, c.CentreLat, c.CentreLon);
            var d = SurveyGrid.Dist(v.HomeLat, v.HomeLon, c.CentreLat, c.CentreLon);
            c.TurnaroundSec = 2 * d / Math.Max(1, v.Cruise) + po.SwapMin * 60 + FleetSurvey.TakeoffM / 2.5;
            c.Airframes = c.OnStationSec <= 60 ? 0 : (int)Math.Ceiling((c.OnStationSec + c.TurnaroundSec) / c.OnStationSec);
        }

        /// <summary>The cell's lanes as one closed loop (even lane count, so the last lane ends where the first starts); loop seconds.</summary>
        private static List<SurveyPoint> Loop(FleetSurvey.Plane pl, FleetSurveyVehicle v, out double loopSec, out int lanes)
        {
            var t = new List<SurveyPoint>();
            loopSec = 0;
            lanes = 0;
            var w = v.To - v.From;
            int n = Math.Max(1, (int)Math.Ceiling(w / Math.Max(1, v.LaneM) - 1e-6));
            if (n > 1 && n % 2 == 1)
                n++;
            var step = w / n;
            var order = LoopOrder(n);
            bool up = true;
            double len = 0;
            foreach (var i in order)
            {
                var u = v.From + step * (i + 0.5);
                var c = pl.Cuts(u);
                if (c.Count < 2)
                    continue;
                double a = c[0], b = c[c.Count - 1];
                var s = pl.Back(u, up ? a : b);
                var e = pl.Back(u, up ? b : a);
                t.Add(new SurveyPoint { Lat = s[0], Lon = s[1], Tag = "S" });
                t.Add(new SurveyPoint { Lat = e[0], Lon = e[1], Tag = "E" });
                len += Math.Abs(b - a);
                lanes++;
                up = !up;
            }

            for (int k = 1; k < t.Count; k++)
                if (t[k].Tag == "S")
                    len += SurveyGrid.Dist(t[k - 1].Lat, t[k - 1].Lon, t[k].Lat, t[k].Lon);
            if (t.Count > 1)
                len += SurveyGrid.Dist(t[t.Count - 1].Lat, t[t.Count - 1].Lon, t[0].Lat, t[0].Lon);   // back to the first lane
            loopSec = len / (v.Cruise * Pace) + lanes * TurnSec(v, v.LaneM);
            for (int k = 0; k < t.Count; k++)
            {
                var a = t[Math.Max(0, k - 1)];
                t[k].Hdg = SurveyGrid.Bearing(a.Lat, a.Lon, t[k].Lat, t[k].Lon);
            }

            return t;
        }

        /// <summary>
        /// The fleet survey's mission (take-off, transit at its own height, lanes, return, its airframe's landing) with the lanes made
        /// a loop: DO_JUMP back to the first lane for ever, then DO_LAND_START, which the GCS makes current when the vehicle is relieved.
        /// </summary>
        internal static JArray LoopMission(FleetSurveyVehicle v, SurveyOptions o)
        {
            var items = FleetSurvey.Mission(v, o);
            int first = -1, last = -1;
            for (int i = 0; i < items.Count; i++)
                if ((bool?)items[i]["sv"] == true && ((int?)items[i]["cmd"] == 16 || (int?)items[i]["cmd"] == 82))
                {
                    if (first < 0)
                        first = i;
                    last = i;
                }

            if (first < 0)
                return items;
            // page items: index i is mission item i + 1 (home is 0)
            items.Insert(last + 1, SurveyGrid.Item(177, 3, 0, 0, 0, first + 1, -1));
            if (!items.Skip(last + 2).Any(x => (int?)x["cmd"] == 189))
                items.Insert(last + 2, SurveyGrid.Item(189, 3, 0, 0, 0));
            return items;
        }

        /// <summary>The page answer: the fleet survey's shape (vehicles with items, strip, track…) plus the patrol figures.</summary>
        public static JObject ToJson(PatrolResult p, PatrolOptions po)
        {
            var o = FleetSurvey.ToJson(p.R);
            o["patrol"] = new JObject
            {
                ["revisitSec"] = new JArray(p.Revisit.Select(x => x.HasValue ? (JToken)Math.Round(x.Value) : null)),
                ["targetSec"] = new JArray(po.RevisitMin.Select(x => x * 60)),
                ["gsdM"] = new JArray(Enumerable.Range(1, 3).Select(l => Math.Round(po.MaxGsdM(l), 3))),
                ["px"] = new JArray(Enumerable.Range(0, 3).Select(i => Math.Round(Johnson.PixelsNeeded(po.Task[i], po.Prob[i], po.PxPerCycle), 1))),
                ["airframes"] = p.AirframesNeeded, ["fleet"] = p.Fleet, ["shortfall"] = p.Shortfall,
                ["notes"] = new JArray(p.Notes),
                ["cells"] = new JArray(p.Cells.Where(c => c.V.Used).Select(c => new JObject
                {
                    ["key"] = c.V.Key, ["level"] = c.Level, ["levels"] = new JArray(c.Levels), ["loopSec"] = Math.Round(c.LoopSec),
                    ["onStationSec"] = Math.Round(c.OnStationSec), ["airframes"] = c.Airframes, ["gsdM"] = Math.Round(c.GsdM, 3), ["altM"] = c.V.AltM,
                    ["reliefs"] = new JArray(c.Reliefs.Select(x => new JObject { ["key"] = x.Key, ["name"] = x.Name, ["onStationSec"] = Math.Round(x.OnStationSec) }))
                }))
            };
            return o;
        }
    }
}
