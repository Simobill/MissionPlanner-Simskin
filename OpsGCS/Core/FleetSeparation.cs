using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>One vehicle's mission as the separation check needs it.</summary>
    public sealed class FleetRoute
    {
        public string Key = "", Name = "", Airframe = "";   // copter | quad | fw
        public double Cruise = 10;                          // m/s
        public double StartSec;                             // after the first START
        public double HomeLat, HomeLon, HomeAmsl;
        public JArray Items = new JArray();                 // PLAN items
    }

    public sealed class FleetConflict
    {
        public string A, B;                                 // keys
        public double T, HorizM, VertM, Lat, Lon, Seconds;  // T: seconds after the first START; Seconds: how long it lasts
    }

    /// <summary>
    /// Where the vehicles of a fleet plan are over time, and whether two of them can come closer than the minimums at
    /// once (both horizontal and vertical). Vehicles drift off the plan's clock (wind, turns), so each position is
    /// compared with a window of the other's: 10 s, plus 5 % of the time flown. Take-off and the landing itself are left
    /// out: there vehicles share the same ground on purpose and the gap between arrivals is what matters.
    /// </summary>
    public static class FleetSeparation
    {
        public const double SkewSec = 10, DriftPct = 5, SurveyPace = 0.8;

        public struct Sample
        {
            public double T, Lat, Lon, Amsl;
            public bool Cruise;                             // false: climbing out of take-off or landing
        }

        public sealed class Track
        {
            public List<Sample> S = new List<Sample>();
            public double Dur;                              // seconds from START to the landing
        }

        private static double N(JToken i, string k)
        {
            var v = i[k];
            return v == null || v.Type == JTokenType.Null ? 0 : v.Value<double>();
        }

        private static bool Flown(JToken i)
        {
            switch ((int)N(i, "cmd"))
            {
                case 16: case 17: case 18: case 19: case 21: case 22: case 31: case 82: case 84: case 85:
                    return Math.Abs(N(i, "lat")) > 1e-7 || Math.Abs(N(i, "lon")) > 1e-7;
            }

            return false;
        }

        /// <summary>Index of the first item of the landing (DO_LAND_START, or the last RTL / LAND / VTOL_LAND); Count when there is none.</summary>
        public static int LandingStart(JArray items)
        {
            for (int i = items.Count - 1; i >= 0; i--)
            {
                var c = (int)N(items[i], "cmd");
                if (c != 20 && c != 21 && c != 85)
                    continue;
                for (int k = i - 1; k >= 0; k--)
                    if ((int)N(items[k], "cmd") == 189)
                        return k;
                return i;
            }

            return items.Count;
        }

        /// <summary>
        /// Flies the items on the clock, with the same rules as PLAN's endurance check: cruise speed or the last
        /// DO_CHANGE_SPEED, 80 % of it on survey legs (marked "sv"), holds where the airframe keeps them.
        /// </summary>
        public static Track Fly(FleetRoute r, Func<double, double, double?> ground, double stepSec = 2)
        {
            var o = new Track();
            var land = LandingStart(r.Items);
            double t = 0, la = r.HomeLat, lo = r.HomeLon, alt = r.HomeAmsl, speed = Math.Max(0.5, r.Cruise);
            int frame = 0;
            double z = r.HomeAmsl;
            Func<double, double, double> gnd = (a, b) => (ground == null ? null : ground(a, b)) ?? r.HomeAmsl;
            Func<double, double, int, double, double> amsl = (a, b, f, h) => f == 10 ? gnd(a, b) + h : f == 0 ? h : r.HomeAmsl + h;
            Action<double, double, double, double, bool> put = (tt, a, b, h, c) => o.S.Add(new Sample { T = tt, Lat = a, Lon = b, Amsl = h, Cruise = c });
            put(0, la, lo, alt, false);
            var took = false;
            for (int i = 0; i < r.Items.Count; i++)
            {
                var it = r.Items[i];
                var cmd = (int)N(it, "cmd");
                if (cmd == 178 && N(it, "p2") > 0 && N(it, "p1") < 2)
                    speed = N(it, "p2");
                if (cmd == 93)
                {
                    t += Math.Max(0, N(it, "p1"));
                    put(t, la, lo, alt, took && i < land);
                }

                if ((cmd == 22 || cmd == 84) && !took)
                {
                    // the climb to the take-off altitude, over home
                    t += Math.Max(0, N(it, "alt")) / (r.Airframe == "fw" ? 3 : 2.5);
                    frame = 3;
                    z = N(it, "alt");
                    alt = r.HomeAmsl + z;
                    put(t, la, lo, alt, false);
                    took = true;
                    if (!Flown(it))
                        continue;
                }

                double la2, lo2;
                if (cmd == 20)
                {
                    la2 = r.HomeLat;
                    lo2 = r.HomeLon;
                }
                else if (Flown(it))
                {
                    la2 = N(it, "lat");
                    lo2 = N(it, "lon");
                }
                else
                    continue;

                var f2 = cmd == 20 ? frame : (int)N(it, "frame");
                var z2 = cmd == 20 ? z : N(it, "alt");
                var len = SurveyGrid.Dist(la, lo, la2, lo2);
                var v = speed * ((bool?)it["sv"] == true ? SurveyPace : 1);
                var dt = len / v;
                var n = Math.Max(1, (int)Math.Ceiling(dt / stepSec));
                var alt2 = amsl(la2, lo2, f2, z2);
                var follow = frame == 10 && f2 == 10;
                var cruise = took && i < land;
                for (int k = 1; k <= n; k++)
                {
                    var q = (double)k / n;
                    double a = la + (la2 - la) * q, b = lo + (lo2 - lo) * q;
                    put(t + dt * q, a, b, follow ? gnd(a, b) + z + (z2 - z) * q : alt + (alt2 - alt) * q, cruise);
                }

                t += dt;
                la = la2;
                lo = lo2;
                alt = alt2;
                frame = f2;
                z = z2;
                var hold = cmd == 19 || (r.Airframe == "copter" && (cmd == 16 || cmd == 82)) ? Math.Max(0, N(it, "p1")) : 0;
                if (hold > 0)
                {
                    for (var h = stepSec; h < hold; h += stepSec)
                        put(t + h, la, lo, alt, cruise);
                    t += hold;
                    put(t, la, lo, alt, cruise);
                }
            }

            o.Dur = t;
            return o;
        }

        /// <summary>The closest approach of every pair that breaks both minimums; empty when the plan keeps them.</summary>
        public static List<FleetConflict> Check(IList<FleetRoute> routes, double sepH, double sepV, Func<double, double, double?> ground)
        {
            return Check(routes, routes.Select(r => Fly(r, ground)).ToList(), sepH, sepV);
        }

        /// <summary>
        /// The shortest START interval over gapSec that keeps every pair apart, from the steps tried; null when none does
        /// (the routes themselves cross) or when the present one already does.
        /// </summary>
        public static double? GapThatClears(IList<FleetRoute> routes, IList<Track> tracks, double sepH, double sepV, double gapSec)
        {
            var keep = routes.Select(r => r.StartSec).ToList();
            try
            {
                foreach (var g in new[] { 20.0, 30, 45, 60, 90, 120, 180 }.Where(x => x > gapSec))
                {
                    for (int i = 0; i < routes.Count; i++)
                        routes[i].StartSec = i * g;
                    if (Check(routes, tracks, sepH, sepV).Count == 0)
                        return g;
                }

                return null;
            }
            finally
            {
                for (int i = 0; i < routes.Count; i++)
                    routes[i].StartSec = keep[i];
            }
        }

        public static List<FleetConflict> Check(IList<FleetRoute> routes, IList<Track> tracks, double sepH, double sepV)
        {
            var outp = new List<FleetConflict>();
            if (routes.Count < 2)
                return outp;
            double my, mx;
            SurveyGrid.Metres(routes[0].HomeLat, out my, out mx);
            for (int i = 0; i < routes.Count; i++)
            {
                for (int j = i + 1; j < routes.Count; j++)
                {
                    var a = tracks[i].S;
                    var b = tracks[j].S;
                    double sa = routes[i].StartSec, sb = routes[j].StartSec;
                    FleetConflict worst = null;
                    double best = double.MaxValue, secs = 0, prevT = 0;
                    var lo = 0;
                    for (int k = 0; k < a.Count; k++)
                    {
                        var p = a[k];
                        var dtA = k > 0 ? p.T - prevT : 0;
                        prevT = p.T;
                        if (!p.Cruise)
                            continue;
                        var abs = sa + p.T;
                        var win = SkewSec + p.T * DriftPct / 100;
                        while (lo < b.Count && sb + b[lo].T < abs - win - 1)
                            lo++;
                        var hit = false;
                        // the window only grows slower than time passes (5 % of it), so its lower edge never moves back
                        for (int m = lo; m < b.Count && sb + b[m].T <= abs + win; m++)
                        {
                            var q = b[m];
                            if (!q.Cruise || Math.Abs(q.Amsl - p.Amsl) >= sepV)
                                continue;
                            double dy = (q.Lat - p.Lat) * my, dx = (q.Lon - p.Lon) * mx;
                            if (Math.Abs(dy) >= sepH || Math.Abs(dx) >= sepH)
                                continue;
                            var h = Math.Sqrt(dx * dx + dy * dy);
                            if (h >= sepH)
                                continue;
                            hit = true;
                            if (h >= best)
                                continue;
                            best = h;
                            worst = new FleetConflict { A = routes[i].Key, B = routes[j].Key, T = abs, HorizM = h, VertM = Math.Abs(q.Amsl - p.Amsl), Lat = p.Lat, Lon = p.Lon };
                        }

                        if (hit)
                            secs += dtA;
                    }

                    if (worst != null)
                    {
                        worst.Seconds = secs;
                        outp.Add(worst);
                    }
                }
            }

            return outp;
        }

        public static JObject ToJson(IList<FleetRoute> routes, IList<Track> tracks, IList<FleetConflict> conflicts)
        {
            return new JObject
            {
                ["conflicts"] = new JArray(conflicts.Select(c => new JObject
                {
                    ["a"] = c.A, ["b"] = c.B, ["t"] = Math.Round(c.T), ["h"] = Math.Round(c.HorizM), ["v"] = Math.Round(c.VertM),
                    ["lat"] = Math.Round(c.Lat, 6), ["lon"] = Math.Round(c.Lon, 6), ["sec"] = Math.Round(c.Seconds)
                })),
                ["arrivals"] = new JArray(routes.Select((r, i) => new JObject { ["key"] = r.Key, ["start"] = Math.Round(r.StartSec), ["t"] = Math.Round(r.StartSec + tracks[i].Dur) }))
            };
        }
    }
}
