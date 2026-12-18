using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>A vehicle offered to a fleet survey, and the strip it got.</summary>
    public sealed class FleetSurveyVehicle
    {
        public string Key = "", Name = "", Airframe = "";   // copter | quad | fw; anything else cannot survey
        public SurveyCamera Camera;
        public double Cruise = 10, EnduranceMin, ReservePct = 20, BankDeg = 45;
        public double? CeilingM, LinkRangeKm, WindFrom;
        /// <summary>The landing figures from the vehicle's own parameters; null: from its cruise speed and bank.</summary>
        public LandingProfile Landing;
        public double HomeLat, HomeLon, HomeAmsl;

        // the answer
        public bool Used;
        public string Why;                                  // not used: why
        public double AltM, LaneM, ShotM, FootW, FootH, TransitM, AreaM2, LengthM, DurSec, UsableSec, FarKm;
        public int Skip, Lanes, Shots, Slot;
        public List<double[]> Strip = new List<double[]>();
        public List<SurveyPoint> Track = new List<SurveyPoint>();
        public JArray Items = new JArray();
        public double? SidelapMin, AglMin;
        internal double From, To;
    }

    public sealed class FleetSurveyResult
    {
        public string Error;
        public double Angle, AreaM2, LeftM2, EndSec;
        public List<FleetSurveyVehicle> Vehicles = new List<FleetSurveyVehicle>();
        public List<double[]> Left = new List<double[]>();
        public List<FleetConflict> Conflicts = new List<FleetConflict>();
        public List<FleetRoute> Routes = new List<FleetRoute>();
        public List<FleetSeparation.Track> Tracks = new List<FleetSeparation.Track>();
    }

    /// <summary>
    /// One survey flown by several different vehicles at once. The area is cut into side-by-side strips along the lanes,
    /// each as wide as its vehicle covers in the time they all take, at the same ground resolution: every vehicle gets
    /// the altitude its own camera needs, and its own lane gap. A strip never asks for more than the vehicle's endurance
    /// less its reserve; what the fleet cannot reach is reported, not squeezed in. All strips are flown in the same
    /// direction across the area, so neighbours stay apart, and each vehicle has its own altitude to and from its strip.
    /// Pure: nothing here reaches a vehicle.
    /// </summary>
    public static class FleetSurvey
    {
        public const double TakeoffM = 30;
        private const double Sliver = 1;                    // metres
        private const double Margin = 0.97;                 // endurance kept back for what the estimate leaves out
        private const double D2R = Math.PI / 180;

        /// <summary>The area in metres: u across the lanes, v along them.</summary>
        internal sealed class Plane
        {
            public double La0, Lo0, My, Mx, S, C, A, B;     // A, B: first and last u
            public List<double[]> P;

            public Plane(IList<double[]> area, double angle)
            {
                La0 = area.Average(p => p[0]);
                Lo0 = area.Average(p => p[1]);
                SurveyGrid.Metres(La0, out My, out Mx);
                S = Math.Sin(angle * D2R);
                C = Math.Cos(angle * D2R);
                P = area.Select(p => To(p[0], p[1])).ToList();
                A = P.Min(p => p[0]);
                B = P.Max(p => p[0]);
            }

            public double[] To(double la, double lo)
            {
                double x = (lo - Lo0) * Mx, y = (la - La0) * My;
                return new[] { x * C - y * S, x * S + y * C };
            }

            public double[] Back(double u, double v)
            {
                return new[] { La0 + (v * C - u * S) / My, Lo0 + (u * C + v * S) / Mx };
            }

            /// <summary>Where a lane at u lies inside the area: pairs of v, low to high.</summary>
            public List<double> Cuts(double u)
            {
                var l = new List<double>();
                for (int i = 0, j = P.Count - 1; i < P.Count; j = i++)
                    if (P[i][0] > u != P[j][0] > u)
                        l.Add(P[j][1] + (P[i][1] - P[j][1]) * (u - P[j][0]) / (P[i][0] - P[j][0]));
                l.Sort();
                return l;
            }

            /// <summary>The part of the area between two u, as a ring in degrees.</summary>
            public List<double[]> Clip(double a, double b)
            {
                return Half(Half(P, a, 1), b, -1).Select(p => Back(p[0], p[1])).ToList();
            }

            private static List<double[]> Half(List<double[]> p, double at, int side)
            {
                var o = new List<double[]>();
                for (int i = 0, j = p.Count - 1; i < p.Count; j = i++)
                {
                    bool ci = (p[i][0] - at) * side >= 0, cj = (p[j][0] - at) * side >= 0;
                    if (ci != cj)
                    {
                        var f = (at - p[j][0]) / (p[i][0] - p[j][0]);
                        o.Add(new[] { at, p[j][1] + (p[i][1] - p[j][1]) * f });
                    }

                    if (ci)
                        o.Add(p[i]);
                }

                return o;
            }
        }

        // ------------------------------------------------------------------ lanes

        /// <summary>
        /// The order to fly n lanes so that each turn spans at least k of them (k = 1: one after the other). It works
        /// its way across, so a vehicle leaves its neighbour behind; only the last turns may be tighter.
        /// </summary>
        public static List<int> LaneOrder(int n, int k)
        {
            var o = new List<int>();
            var done = new bool[Math.Max(0, n)];
            int cur = 0, low = 0;
            while (o.Count < n)
            {
                done[cur] = true;
                o.Add(cur);
                while (low < n && done[low])
                    low++;
                var next = -1;
                for (int i = low; i < n && i <= Math.Max(low, cur) + k + 1; i++)
                    if (!done[i] && Math.Abs(i - cur) >= k)
                    {
                        next = i;
                        break;
                    }

                if (next < 0)
                {
                    // nothing far enough: the farthest one left
                    for (int i = low; i < n; i++)
                        if (!done[i] && (next < 0 || Math.Abs(i - cur) > Math.Abs(next - cur)))
                            next = i;
                }

                if (next < 0)
                    break;
                cur = next;
            }

            return o;
        }

        private struct Pass
        {
            public double U, V0, V1;                        // flown from V0 to V1
            public bool Up;
        }

        /// <summary>The lanes of a strip in flying order, entered at the end nearer to (hu, hv).</summary>
        private static List<Pass> Lanes(Plane pl, FleetSurveyVehicle v, double a, double b, int dir, double[] home)
        {
            var r = new List<Pass>();
            var n = Math.Max(1, (int)Math.Ceiling((b - a) / v.LaneM - 1e-6));
            var step = (b - a) / n;
            bool up = true, first = true;
            foreach (var i in LaneOrder(n, v.Skip + 1))
            {
                var u = dir > 0 ? a + step * (i + .5) : b - step * (i + .5);
                var c = pl.Cuts(u);
                if (c.Count < 2)
                    continue;
                if (first)
                {
                    up = Math.Abs(c[0] - home[1]) <= Math.Abs(c[c.Count - 1] - home[1]);
                    first = false;
                }

                for (int k = 0; k + 1 < c.Count; k += 2)
                {
                    var m = up ? k : c.Count - 2 - k;
                    r.Add(up ? new Pass { U = u, V0 = c[m], V1 = c[m + 1], Up = true } : new Pass { U = u, V0 = c[m + 1], V1 = c[m], Up = false });
                }

                up = !up;
            }

            return r;
        }

        /// <summary>What the landing block is sized from: the same figures PLAN checks it with.</summary>
        private static LandingProfile Profile(FleetSurveyVehicle v)
        {
            return v.Landing ?? new LandingProfile { CruiseMs = v.Cruise, BankDeg = v.BankDeg };
        }

        private static double Hyp(double a, double b)
        {
            return Math.Sqrt(a * a + b * b);
        }

        /// <summary>Seconds from START to the ground for a strip, as FleetSeparation.Fly will count them.</summary>
        private static double Time(Plane pl, FleetSurveyVehicle v, SurveyOptions o, double a, double b, int dir, double[] home)
        {
            var l = Lanes(pl, v, a, b, dir, home);
            if (l.Count == 0)
                return 0;
            double len = 0;
            var wps = 0;
            for (int i = 0; i < l.Count; i++)
            {
                var p = l[i];
                var lane = Math.Abs(p.V1 - p.V0) + Math.Max(0, p.Up ? o.LeadIn1 + o.Overshoot1 : o.LeadIn2 + o.Overshoot2);
                len += lane;
                wps += o.Trigger == "digicam" && v.ShotM > 0 ? (int)(lane / v.ShotM) + 2 : 2;
                if (i > 0)
                    len += Hyp(p.U - l[i - 1].U, p.V0 - l[i - 1].V1);
            }

            var z = l[l.Count - 1];
            var way = Hyp(l[0].U - home[0], l[0].V0 - home[1]) + Hyp(z.U - home[0], z.V1 - home[1]);
            if (v.Airframe == "fw")
            {
                // round the approach: out to its pattern and back, at worst
                var p = Profile(v);
                way += Math.Max(3000, 2 * (LandingBlocks.FinalM(p) + 3 * LandingBlocks.TurnRadius(p) + 50));
            }

            return TakeoffM / 2.5 + way / v.Cruise + len / (v.Cruise * FleetSeparation.SurveyPace) + (v.Airframe == "copter" ? wps * o.Delay : 0);
        }

        // ------------------------------------------------------------------ sharing the area

        /// <summary>The widest strip from a that this vehicle finishes within t; a when it cannot fly even one lane.</summary>
        private static double Reach(Plane pl, FleetSurveyVehicle v, SurveyOptions o, double a, double end, double t, int dir, double[] home)
        {
            t = Math.Min(t, v.UsableSec * Margin);
            if (Time(pl, v, o, a, end, dir, home) <= t)
                return end;
            double lo = a, hi = end;
            for (int i = 0; i < 18 && hi - lo > 0.5; i++)
            {
                var m = (lo + hi) / 2;
                if (Time(pl, v, o, a, m, dir, home) <= t)
                    lo = m;
                else
                    hi = m;
            }

            return lo - a < Math.Min(v.LaneM, end - a) * .5 ? a : lo;   // not worth a flight for less than half a lane
        }

        private static double[] Share(Plane pl, IList<FleetSurveyVehicle> vs, IList<double[]> homes, SurveyOptions o, double a, double b, double t, int dir)
        {
            var cut = new double[vs.Count + 1];
            cut[0] = a;
            for (int i = 0; i < vs.Count; i++)
                cut[i + 1] = cut[i] >= b - Sliver ? cut[i] : Reach(pl, vs[i], o, cut[i], b, t, dir, homes[i]);
            return cut;
        }

        private static IEnumerable<int[]> Orders(IList<FleetSurveyVehicle> v)
        {
            var n = v.Count;
            if (n <= 4)
            {
                foreach (var p in Permute(Enumerable.Range(0, n).ToArray(), 0))
                    yield return p;
                yield break;
            }

            // beyond four vehicles: a few good guesses. The fast and long-legged take the far strips, or the near ones
            var rate = Enumerable.Range(0, n).OrderBy(i => v[i].UsableSec * v[i].Cruise).ToArray();
            yield return rate;
            yield return rate.Reverse().ToArray();
            yield return Enumerable.Range(0, n).ToArray();
            yield return Enumerable.Range(0, n).Reverse().ToArray();
        }

        private static IEnumerable<int[]> Permute(int[] a, int k)
        {
            if (k >= a.Length - 1)
            {
                yield return (int[])a.Clone();
                yield break;
            }

            for (int i = k; i < a.Length; i++)
            {
                var t = a[k]; a[k] = a[i]; a[i] = t;
                foreach (var p in Permute(a, k + 1))
                    yield return p;
                t = a[k]; a[k] = a[i]; a[i] = t;
            }
        }

        private sealed class Plan
        {
            public Plane Pl;
            public int[] Order;
            public int Dir;
            public double[] Cut;
            public double T, Left;
        }

        // ------------------------------------------------------------------ build

        /// <param name="o">Angle, overlaps, trigger and copter options; altitude, camera and spacing come per vehicle. Frame 3 or 10.</param>
        /// <param name="gsdCm">Ground resolution for every vehicle, cm per pixel.</param>
        /// <param name="gapSec">Seconds between STARTs, in the order of the vehicles.</param>
        public static FleetSurveyResult Build(IList<double[]> area, SurveyOptions o, double gsdCm, double gapSec, IList<FleetSurveyVehicle> fleet,
            double minClearM, double sepH, double sepV, Func<double, double, double?> ground)
        {
            var r = new FleetSurveyResult { Vehicles = fleet.ToList() };
            if (area == null || area.Count < 3 || SurveyGrid.AreaM2(area) < 1)
                return Fail(r, "The area needs at least 3 corners");
            if (area.Any(p => Math.Abs(p[0]) > 80 || Math.Abs(p[1]) > 180) || area.Max(p => p[1]) - area.Min(p => p[1]) > 2 || area.Max(p => p[0]) - area.Min(p => p[0]) > 2)
                return Fail(r, "The area is too large or too close to a pole");
            if (!(gsdCm > 0))
                return Fail(r, "Give the ground resolution");
            r.AreaM2 = SurveyGrid.AreaM2(area);
            r.Angle = o.Angle ?? SurveyGrid.LongestSide(area);
            // shares are cut from one edge on; seen from the other end of the lanes, from the opposite edge
            var planes = new[] { new Plane(area, r.Angle), new Plane(area, r.Angle + 180) };
            Func<double, double, double?> gnd = (la, lo) => ground == null ? null : ground(la, lo);
            var top = Samples(area).Select(p => gnd(p[0], p[1])).Where(g => g.HasValue).Select(g => g.Value).DefaultIfEmpty(0).Max();

            foreach (var v in fleet)
                v.Why = Prepare(v, o, gsdCm, minClearM, top, planes[0].B - planes[0].A);
            var use = fleet.Where(v => v.Why == null).ToList();
            if (use.Count == 0)
                return Fail(r, "No vehicle can fly this survey: " + string.Join("; ", fleet.Select(v => v.Name + ", " + v.Why)));

            var max = use.Max(v => v.UsableSec);
            var plans = new List<Plan>();
            foreach (var pl in planes)
            {
                double uA = pl.A, uB = pl.B;
                var homes = use.Select(v => pl.To(v.HomeLat, v.HomeLon)).ToList();
                foreach (var ord in Orders(use))
                foreach (var dir in new[] { 1, -1 })
                {
                    var vs = ord.Select(i => use[i]).ToList();
                    var hs = ord.Select(i => homes[i]).ToList();
                    double lo = 0, hi = max;
                    var cut = Share(pl, vs, hs, o, uA, uB, hi, dir);
                    var left = uB - cut[cut.Length - 1];
                    // a sliver under the edge of the last photo is covered; stretching a strip over it could cost a whole lane
                    if (left <= Sliver)
                    {
                        left = 0;
                        for (int i = 0; i < 16 && hi - lo > 2; i++)
                        {
                            var m = (lo + hi) / 2;
                            var c = Share(pl, vs, hs, o, uA, uB, m, dir);
                            if (uB - c[c.Length - 1] <= Sliver)
                            {
                                hi = m;
                                cut = c;
                            }
                            else
                                lo = m;
                        }
                    }

                    // what is left counts by area: the ends of an area are often narrow
                    plans.Add(new Plan { Pl = pl, Order = ord, Dir = dir, Cut = cut, T = hi, Left = left > 0 ? SurveyGrid.AreaM2(pl.Clip(cut[cut.Length - 1], uB)) : 0 });
                }
            }

            if (plans.All(p => p.Cut[p.Cut.Length - 1] <= p.Pl.A))
            {
                foreach (var v in use)
                    v.Why = "its endurance does not reach the area and back";
                return Fail(r, "No vehicle has the endurance to reach this area and come back");
            }

            // the plans that cover most, the quickest few of them; of these the one that keeps the vehicles apart
            var best = plans.OrderBy(p => p.Left).ThenBy(p => p.T).First();
            FleetSurveyResult pick = null;
            foreach (var p in plans.Where(q => q.Left <= best.Left + r.AreaM2 * .01 && q.T <= best.T * 1.08).OrderBy(q => q.T).Take(10))
            {
                foreach (var flip in new[] { false, true })
                {
                    if (pick != null && pick.Conflicts.Count == 0)
                        break;
                    var c = Lay(use, o, p, flip, gapSec, minClearM, sepH, sepV, gnd);
                    // the flown time is the one that counts, not the estimate the shares came from
                    if (c.Vehicles.Any(v => v.Used && v.DurSec > v.UsableSec))
                        continue;
                    if (pick == null || c.Conflicts.Sum(x => x.Seconds + 1) < pick.Conflicts.Sum(x => x.Seconds + 1))
                        pick = c;
                }
            }

            if (pick == null)
                return Fail(r, "No share keeps every vehicle inside its reserve: choose a coarser resolution or a smaller area");
            pick.AreaM2 = r.AreaM2;
            pick.Angle = r.Angle;
            // the answer in the caller's order, the ones left out included
            pick.Vehicles = fleet.Select(v => pick.Vehicles.FirstOrDefault(x => x.Key == v.Key) ?? v).ToList();
            return pick;
        }

        private static FleetSurveyResult Fail(FleetSurveyResult r, string why)
        {
            r.Error = why;
            return r;
        }

        /// <summary>The altitude, lane gap and usable time of a vehicle at this resolution; or why it cannot take part.</summary>
        private static string Prepare(FleetSurveyVehicle v, SurveyOptions o, double gsdCm, double minClearM, double topAmsl, double width)
        {
            v.Used = false;
            if (v.Airframe != "copter" && v.Airframe != "quad" && v.Airframe != "fw")
                return "not an aircraft";
            if (v.Camera == null || !v.Camera.Valid)
                return "no survey camera chosen";
            if (!(v.EnduranceMin > 0))
                return "no endurance figure in its FLEET role";
            if (!(v.Cruise > 0.5))
                return "no cruise speed";
            // the distance to the centre of the picture that gives the resolution; the height is less when it looks ahead
            v.AltM = Math.Round(gsdCm / 100 * v.Camera.ImageH * v.Camera.FocalMm / v.Camera.SensorH * Math.Sin(v.Camera.TiltDeg * D2R), 1);
            if (v.AltM < minClearM)
                return "its camera needs " + Math.Round(v.AltM) + " m for this resolution, below the " + Math.Round(minClearM) + " m clearance";
            if (v.CeilingM.HasValue && topAmsl + v.AltM > v.CeilingM.Value)
                return "its camera needs " + Math.Round(v.AltM) + " m above the ground, over its " + Math.Round(v.CeilingM.Value) + " m ceiling";
            double g;
            SurveyGrid.Footprint(v.Camera, v.AltM, out v.FootW, out v.FootH, out g);
            SurveyGrid.Spacing(v.Camera, v.AltM, o.CamForward, o.Overlap, o.Sidelap, out v.LaneM, out v.ShotM);
            if (v.LaneM < 1 || width / v.LaneM > SurveyGrid.MaxLanes / 2)
                return "too many lanes for this area at this resolution";
            v.UsableSec = v.EnduranceMin * 60 * (1 - Math.Max(0, Math.Min(90, v.ReservePct)) / 100);
            // a plane turns onto a lane at least a turn away and fills the gaps on the way back
            var turn = v.Airframe == "copter" ? 0 : 2 * v.Cruise * v.Cruise / (9.80665 * Math.Tan(Math.Max(10, Math.Min(70, v.BankDeg)) * D2R));
            v.Skip = Math.Max(0, (int)Math.Ceiling(turn / v.LaneM - 0.02) - 1);
            return null;
        }

        private static IEnumerable<double[]> Samples(IList<double[]> area)
        {
            for (int i = 0; i < area.Count; i++)
                for (int k = 0; k < 20; k++)
                {
                    var b = area[(i + 1) % area.Count];
                    yield return new[] { area[i][0] + (b[0] - area[i][0]) * k / 20, area[i][1] + (b[1] - area[i][1]) * k / 20 };
                }
            yield return new[] { area.Average(p => p[0]), area.Average(p => p[1]) };
        }

        // ------------------------------------------------------------------ from shares to missions

        private static FleetSurveyResult Lay(List<FleetSurveyVehicle> use, SurveyOptions o, Plan p, bool flip, double gapSec,
            double minClearM, double sepH, double sepV, Func<double, double, double?> ground)
        {
            var r = new FleetSurveyResult();
            var pl = p.Pl;
            double uA = pl.A, uB = pl.B;
            var homes = use.Select(v => pl.To(v.HomeLat, v.HomeLon)).ToList();
            var all = use.Select(Copy).ToList();
            for (int i = 0; i < p.Order.Length; i++)
            {
                var v = all[p.Order[i]];
                v.From = p.Cut[i];
                v.To = p.Cut[i + 1];
                v.Used = v.To - v.From > .5;
                if (!v.Used)
                    v.Why = Time(pl, v, o, uA, Math.Min(uB, uA + v.LaneM), p.Dir, homes[p.Order[i]]) > v.UsableSec * Margin && Time(pl, v, o, Math.Max(uA, uB - v.LaneM), uB, p.Dir, homes[p.Order[i]]) > v.UsableSec * Margin
                        ? "its endurance does not reach the area and back"
                        : p.Left > 1 ? "what is left is beyond its endurance" : "not needed: the others finish sooner without it";
            }

            var on = all.Where(v => v.Used).ToList();
            for (int i = 0; i < on.Count; i++)
            {
                var v = on[i];
                v.Slot = i;
                var home = pl.To(v.HomeLat, v.HomeLon);
                var passes = Lanes(pl, v, v.From, v.To, p.Dir, home);
                v.Strip = pl.Clip(v.From, v.To);
                v.AreaM2 = SurveyGrid.AreaM2(v.Strip);
                v.Track = ToTrack(pl, passes, v, o);
                v.Lanes = passes.Count;
                v.Shots = o.Trigger == "none" ? 0 : v.Track.Count(x => x.Tag == "M");
            }

            Transits(flip ? Enumerable.Reverse(on).ToList() : on, o, minClearM, sepV, ground);
            foreach (var v in on)
            {
                v.Items = Mission(v, o);
                var route = new FleetRoute
                {
                    Key = v.Key, Name = v.Name, Airframe = v.Airframe, Cruise = v.Cruise, StartSec = v.Slot * gapSec,
                    HomeLat = v.HomeLat, HomeLon = v.HomeLon, HomeAmsl = v.HomeAmsl, Items = v.Items
                };
                var t = FleetSeparation.Fly(route, ground);
                r.Routes.Add(route);
                r.Tracks.Add(t);
                v.DurSec = t.Dur;
                r.EndSec = Math.Max(r.EndSec, route.StartSec + t.Dur);
                v.FarKm = t.S.Max(s => SurveyGrid.Dist(v.HomeLat, v.HomeLon, s.Lat, s.Lon)) / 1000;
                for (int i = 1; i < v.Track.Count; i++)
                    v.LengthM += SurveyGrid.Dist(v.Track[i - 1].Lat, v.Track[i - 1].Lon, v.Track[i].Lat, v.Track[i].Lon);
                // the ground under the strip, as for a single survey
                var one = new SurveyResult { Track = v.Track, LaneM = v.LaneM, ShotM = v.ShotM };
                SurveyGrid.Terrain(one, new SurveyOptions { Alt = v.AltM, Frame = o.Frame, Camera = v.Camera, CamForward = o.CamForward }, v.HomeAmsl, ground);
                v.SidelapMin = one.SidelapMin;
                v.AglMin = one.AglMin;
            }

            r.Vehicles = all;
            r.Conflicts = FleetSeparation.Check(r.Routes, r.Tracks, sepH, sepV);
            var last = p.Cut[p.Cut.Length - 1];
            if (uB - last > Sliver)
            {
                r.Left = pl.Clip(last, uB);
                r.LeftM2 = SurveyGrid.AreaM2(r.Left);
            }

            return r;
        }

        private static FleetSurveyVehicle Copy(FleetSurveyVehicle v)
        {
            return new FleetSurveyVehicle
            {
                Key = v.Key, Name = v.Name, Airframe = v.Airframe, Camera = v.Camera, Cruise = v.Cruise, EnduranceMin = v.EnduranceMin, ReservePct = v.ReservePct,
                BankDeg = v.BankDeg, CeilingM = v.CeilingM, LinkRangeKm = v.LinkRangeKm, WindFrom = v.WindFrom, Landing = v.Landing, HomeLat = v.HomeLat, HomeLon = v.HomeLon, HomeAmsl = v.HomeAmsl,
                AltM = v.AltM, LaneM = v.LaneM, ShotM = v.ShotM, FootW = v.FootW, FootH = v.FootH, UsableSec = v.UsableSec, Skip = v.Skip
            };
        }

        private static List<SurveyPoint> ToTrack(Plane pl, List<Pass> passes, FleetSurveyVehicle v, SurveyOptions o)
        {
            var t = new List<SurveyPoint>();
            foreach (var p in passes)
            {
                var d = p.Up ? 1 : -1;
                double lead = p.Up ? o.LeadIn1 : o.LeadIn2, over = p.Up ? o.Overshoot1 : o.Overshoot2, len = Math.Abs(p.V1 - p.V0);
                lead = Math.Max(lead, -len * .45);
                over = Math.Max(over, -len * .45);
                Action<double, string> add = (vv, tag) =>
                {
                    var q = pl.Back(p.U, vv);
                    t.Add(new SurveyPoint { Lat = q[0], Lon = q[1], Tag = tag });
                };
                add(p.V0 - d * lead, "S");
                add(lead < 0 ? p.V0 - d * lead : p.V0, "SM");
                for (var s = v.ShotM / 2; s < len; s += v.ShotM)
                    add(p.V0 + d * s, "M");
                add(over < 0 ? p.V1 + d * over : p.V1, "ME");
                add(p.V1 + d * over, "E");
            }

            SurveyGrid.ShiftBack(t, SurveyGrid.NearM(v.Camera, v.AltM));
            for (int i = 0; i < t.Count; i++)
            {
                var a = t[Math.Max(0, i - 1)];
                t[i].Hdg = SurveyGrid.Bearing(a.Lat, a.Lon, t[i].Lat, t[i].Lon);
            }

            return t;
        }

        /// <summary>
        /// An altitude for each vehicle's way out and back: the vertical minimum away from every other vehicle's way and
        /// from every other survey height, clear of the ground, and as near its own survey height as that allows.
        /// </summary>
        internal static void Transits(List<FleetSurveyVehicle> on, SurveyOptions o, double minClearM, double sepV, Func<double, double, double?> ground)
        {
            var taken = new List<double>();
            foreach (var v in on)
            {
                var floor = minClearM;
                if (o.Frame != 10)
                {
                    // above home: clear the highest ground on the way
                    var ends = new[] { v.Track[0], v.Track[v.Track.Count - 1] };
                    foreach (var e in ends)
                        for (int k = 0; k <= 60; k++)
                        {
                            var g = ground(v.HomeLat + (e.Lat - v.HomeLat) * k / 60, v.HomeLon + (e.Lon - v.HomeLon) * k / 60);
                            if (g.HasValue)
                                floor = Math.Max(floor, g.Value - v.HomeAmsl + minClearM);
                        }
                }

                floor = Math.Ceiling(floor / 5) * 5;
                // 10 m on top: the ground under two vehicles side by side is not level
                var gap = sepV + 10;
                var others = on.Where(x => !ReferenceEquals(x, v)).Select(x => x.AltM).Concat(taken).ToList();
                var best = -1.0;
                for (var c = floor; c <= floor + 1500; c += 5)
                    if (others.All(x => Math.Abs(x - c) >= gap) && (best < 0 || Math.Abs(c - v.AltM) < Math.Abs(best - v.AltM)))
                        best = c;
                v.TransitM = best < 0 ? Math.Max(floor, v.AltM) : best;
                taken.Add(v.TransitM);
            }
        }

        private static double[] Toward(double la, double lo, double la2, double lo2, double m)
        {
            var d = SurveyGrid.Dist(la, lo, la2, lo2);
            var f = d < 1 ? 0 : m / d;
            return new[] { la + (la2 - la) * f, lo + (lo2 - lo) * f };
        }

        /// <summary>Take-off, out at the transit altitude, the lanes, back at the transit altitude, the airframe's own landing at home.</summary>
        internal static JArray Mission(FleetSurveyVehicle v, SurveyOptions o)
        {
            var items = new JArray();
            var slope = v.Airframe == "copter" ? 0.3 : 0.08;
            Func<double, double, double, JObject> wp = (la, lo, alt) => SurveyGrid.Item(16, o.Frame, la, lo, alt);
            items.Add(SurveyGrid.Item(v.Airframe == "quad" ? 84 : 22, 3, 0, 0, TakeoffM, v.Airframe == "fw" ? 15 : 0));

            SurveyPoint s = v.Track[0], e = v.Track[v.Track.Count - 1];
            var d = SurveyGrid.Dist(v.HomeLat, v.HomeLon, s.Lat, s.Lon);
            if (d > 200)
            {
                var a = Toward(v.HomeLat, v.HomeLon, s.Lat, s.Lon, Math.Min(d * .45, Math.Max(50, (v.TransitM - TakeoffM) / slope)));
                var b = Toward(s.Lat, s.Lon, v.HomeLat, v.HomeLon, Math.Min(d * .45, Math.Max(50, Math.Abs(v.TransitM - v.AltM) / slope)));
                items.Add(wp(a[0], a[1], v.TransitM));
                items.Add(wp(b[0], b[1], v.TransitM));
            }

            var lane = new SurveyOptions
            {
                Alt = v.AltM, Frame = o.Frame, Trigger = o.Trigger, BreakStarts = o.BreakStarts, RepServo = o.RepServo, RepPwm = o.RepPwm, RepCycle = o.RepCycle,
                Camera = v.Camera, SetServo = o.SetServo, SetLow = o.SetLow, SetHigh = o.SetHigh, Delay = v.Airframe == "copter" ? o.Delay : 0, Spline = v.Airframe == "copter" && o.Spline,
                HeadingHold = v.Airframe == "copter" && !v.Camera.Oblique ? o.HeadingHold : null
            };
            foreach (var i in SurveyGrid.ToItems(v.Track, lane, v.ShotM).OfType<JObject>())
            {
                i["sv"] = true;
                items.Add(i);
            }

            d = SurveyGrid.Dist(v.HomeLat, v.HomeLon, e.Lat, e.Lon);
            if (d > 200)
            {
                var b = Toward(e.Lat, e.Lon, v.HomeLat, v.HomeLon, Math.Min(d * .45, Math.Max(50, Math.Abs(v.TransitM - v.AltM) / slope)));
                items.Add(wp(b[0], b[1], v.TransitM));
            }

            if (v.Airframe == "fw" || v.Airframe == "quad")
            {
                // the landing block PLAN builds (LandingBlocks): into the wind, else as it comes in
                var hdg = v.WindFrom ?? SurveyGrid.Bearing(e.Lat, e.Lon, v.HomeLat, v.HomeLon);
                var blk = LandingBlocks.Build(v.Airframe, new LandingSite { Lat = v.HomeLat, Lon = v.HomeLon, HeadingDeg = hdg }, Profile(v));
                foreach (var x in blk.Items)
                {
                    var it = SurveyGrid.Item(x.Cmd, x.Frame, x.Lat, x.Lon, x.Alt, x.P1, x.P2, x.P3, x.P4);
                    it["lb"] = "p";                         // PLAN's Landing tool knows it as the primary landing
                    items.Add(it);
                }
            }
            else
            {
                items.Add(wp(v.HomeLat, v.HomeLon, v.TransitM));
                items.Add(SurveyGrid.Item(20, 3, 0, 0, 0));
            }

            return items;
        }

        // ------------------------------------------------------------------ page

        private static double? Opt(JObject o, string k)
        {
            var t = o[k];
            return t != null && (t.Type == JTokenType.Float || t.Type == JTokenType.Integer) ? t.Value<double>() : (double?)null;
        }

        /// <summary>A vehicle as the page sends it. Home without a height takes the ground there.</summary>
        public static FleetSurveyVehicle VehicleFromJson(JObject j, Func<double, double, double?> ground)
        {
            var h = j["home"] as JObject;
            if (h == null || !Opt(h, "lat").HasValue || !Opt(h, "lon").HasValue)
                throw new ArgumentException(((string)j["name"] ?? "a vehicle") + " has no home position");
            var v = new FleetSurveyVehicle
            {
                Key = (string)j["key"] ?? "", Name = (string)j["name"] ?? "", Airframe = (string)j["airframe"] ?? "", Camera = SurveyCamera.FromJson(j["camera"] as JObject),
                Cruise = Opt(j, "cruise") ?? 0, EnduranceMin = Opt(j, "enduranceMin") ?? 0, ReservePct = Opt(j, "reservePct") ?? 20, BankDeg = Opt(j, "bank") ?? 45,
                CeilingM = Opt(j, "ceilingM"), LinkRangeKm = Opt(j, "linkRangeKm"), WindFrom = Opt(j, "windFrom"), HomeLat = Opt(h, "lat").Value, HomeLon = Opt(h, "lon").Value
            };
            v.HomeAmsl = Opt(h, "alt") ?? ground(v.HomeLat, v.HomeLon) ?? 0;
            var pars = j["landing"] as JObject;
            if (pars != null && (v.Airframe == "fw" || v.Airframe == "quad"))
            {
                var d = pars.Properties().Where(x => x.Value.Type == JTokenType.Float || x.Value.Type == JTokenType.Integer).ToDictionary(x => x.Name, x => x.Value.Value<double>());
                v.Landing = LandingProfile.FromParams(d, v.Airframe);
                if (!d.ContainsKey("AIRSPEED_CRUISE") && !d.ContainsKey("TRIM_ARSPD_CM") && v.Cruise > 1)
                    v.Landing.CruiseMs = v.Cruise;
            }

            return v;
        }

        public static JObject ToJson(FleetSurveyResult r)
        {
            Func<double, double, JArray> pt = (a, b) => new JArray(Math.Round(a, 7), Math.Round(b, 7));
            Func<double?, int, JToken> n = (x, d) => x.HasValue ? Math.Round(x.Value, d) : (JToken)null;
            var o = new JObject
            {
                ["ok"] = r.Error == null, ["why"] = r.Error, ["angle"] = Math.Round(r.Angle, 1), ["areaM2"] = Math.Round(r.AreaM2), ["leftM2"] = Math.Round(r.LeftM2), ["endSec"] = Math.Round(r.EndSec),
                ["left"] = new JArray(r.Left.Select(p => pt(p[0], p[1]))),
                ["vehicles"] = new JArray(r.Vehicles.Select(v => v.Used ? new JObject
                {
                    ["key"] = v.Key, ["used"] = true, ["items"] = v.Items, ["strip"] = new JArray(v.Strip.Select(p => pt(p[0], p[1]))),
                    ["track"] = new JArray(v.Track.Where(p => p.Tag != "M").Select(p => pt(p.Lat, p.Lon))),
                    ["home"] = new JObject { ["lat"] = v.HomeLat, ["lon"] = v.HomeLon, ["alt"] = Math.Round(v.HomeAmsl, 1) },
                    ["slot"] = v.Slot, ["altM"] = v.AltM, ["transitM"] = v.TransitM, ["laneM"] = Math.Round(v.LaneM, 1), ["shotM"] = Math.Round(v.ShotM, 1), ["lanes"] = v.Lanes, ["shots"] = v.Shots,
                    ["skip"] = v.Skip, ["areaM2"] = Math.Round(v.AreaM2), ["lengthM"] = Math.Round(v.LengthM), ["durSec"] = Math.Round(v.DurSec), ["usableSec"] = Math.Round(v.UsableSec),
                    ["farKm"] = Math.Round(v.FarKm, 1), ["sidelapMin"] = n(v.SidelapMin, 0), ["aglMin"] = n(v.AglMin, 0)
                } : new JObject { ["key"] = v.Key, ["used"] = false, ["why"] = v.Why }))
            };
            foreach (var p in FleetSeparation.ToJson(r.Routes, r.Tracks, r.Conflicts).Properties())
                o[p.Name] = p.Value;
            return o;
        }
    }
}
