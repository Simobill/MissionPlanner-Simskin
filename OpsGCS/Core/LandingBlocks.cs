using System;
using System.Collections.Generic;
using System.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// Landing blocks (17 Dec): the mission items that bring each airframe down its own way, with the geometry worked out
    /// from the aircraft's own figures. Pure; the page mirrors it in Web/landing.js (keep the two in step: the figures in
    /// LandingBlocksTests are the reference for both).
    ///
    /// Order in a mission: the mission body, then the primary block (flown at the end of the mission), then any alternate
    /// blocks. Every flying block starts with DO_LAND_START, placed where the block starts, because ArduPilot jumps to the
    /// DO_LAND_START nearest the aircraft (RTL_AUTOLAND on Plane, Auto RTL and failsafes on Copter, LAND ALL here). An
    /// alternate after the primary's touchdown is reached only that way, never by the normal mission flow.
    ///
    ///   fw      DO_LAND_START · LOITER_TO_ALT (down to the pattern height, leaves on the tangent) · final approach WP ·
    ///           NAV_LAND (p1 = abort altitude; an abort climbs there and flies the block again from DO_LAND_START)
    ///   quad    DO_LAND_START · entry WP into the wind · VTOL_LAND (the fixed-wing approach slows it from the entry)
    ///   copter  DO_LAND_START · WP over the pad at the approach height (2 s to settle) · NAV_LAND (p2 = precision landing)
    ///   rover / boat   DO_CHANGE_SPEED slow · gate WP · recovery WP; the mission end holds it there (no DO_LAND_START
    ///           in Rover, so a rover has one recovery block only)
    /// </summary>
    public static class LandingBlocks
    {
        public const int Waypoint = 16, LoiterToAlt = 31, NavLand = 21, VtolLand = 85, DoLandStart = 189, DoChangeSpeed = 178, Rtl = 20;
        public const double G = 9.81;

        public static readonly string[] Airframes = { "fw", "quad", "copter", "rover", "boat" };

        /// <summary>True for the airframes whose blocks start with DO_LAND_START (and so can have alternates).</summary>
        public static bool Flies(string airframe)
        {
            return airframe == "fw" || airframe == "quad" || airframe == "copter";
        }

        /// <summary>Approach speed: TECS_LAND_ARSPD when set, else 80 % of cruise, at least 8 m/s.</summary>
        public static double ApproachSpeed(LandingProfile p)
        {
            return p.ApproachMs > 0 ? p.ApproachMs : Math.Max(8, 0.8 * p.CruiseMs);
        }

        /// <summary>Turn radius at cruise and the bank the block plans for (at most 30°), never under WP_LOITER_RAD.</summary>
        public static double TurnRadius(LandingProfile p)
        {
            var bank = Math.Max(15, Math.Min(30, p.BankDeg)) * Math.PI / 180;
            return Math.Max(Math.Abs(p.LoiterRadiusM), p.CruiseMs * p.CruiseMs / (G * Math.Tan(bank)));
        }

        /// <summary>
        /// Final approach length (fixed wing): long enough to finish every turn and fly 25 s steady at approach speed,
        /// at least 400 m and four turn radii; rounded up to 50 m.
        /// </summary>
        public static double FinalM(LandingProfile p)
        {
            return Up50(Math.Max(400, Math.Max(4 * TurnRadius(p), 25 * ApproachSpeed(p))));
        }

        /// <summary>Entry distance (QuadPlane): the deceleration from cruise (Q_TRANS_DECEL) plus 10 s, at least 300 m and three radii.</summary>
        public static double EntryM(LandingProfile p)
        {
            var decel = p.QTransDecel > 0.2 ? p.QTransDecel : 2;
            return Up50(Math.Max(300, Math.Max(3 * TurnRadius(p), p.CruiseMs * p.CruiseMs / (2 * decel) + 10 * p.CruiseMs)));
        }

        /// <summary>The heading to land on: into the wind when it blows more than 2 m/s, else the way the aircraft comes in.</summary>
        public static double Heading(double? windFromDeg, double? windMs, double comingInDeg)
        {
            return windFromDeg.HasValue && (windMs ?? 3) > 2 ? Norm(windFromDeg.Value) : Norm(comingInDeg);
        }

        public static LandingBlock Build(string airframe, LandingSite s, LandingProfile p)
        {
            if (s == null || p == null)
                throw new ArgumentNullException(s == null ? "s" : "p");
            if (Math.Abs(s.Lat) > 90 || Math.Abs(s.Lon) > 180 || (Math.Abs(s.Lat) < 1e-9 && Math.Abs(s.Lon) < 1e-9))
                throw new ArgumentException("the landing site has no position");
            switch (airframe)
            {
                case "fw": return FixedWing(s, p);
                case "quad": return Quad(s, p);
                case "copter": return Copter(s, p);
                case "rover":
                case "boat": return Surface(airframe, s, p);
                default: throw new ArgumentException("no landing for airframe '" + airframe + "'");
            }
        }

        private static LandingBlock FixedWing(LandingSite s, LandingProfile p)
        {
            var b = new LandingBlock { Airframe = "fw", Heading = Norm(s.HeadingDeg) };
            var tan = Math.Tan(Math.Max(2, Math.Min(8, p.GlideDeg)) * Math.PI / 180);
            b.RadiusM = TurnRadius(p);
            b.ApproachMs = ApproachSpeed(p);
            b.FinalM = FinalM(p);
            b.FinalAltM = Math.Round(Math.Max(30, b.FinalM * tan));
            b.PatternM = b.FinalM + Up50(Math.Max(300, 3 * b.RadiusM));
            b.PatternAltM = Math.Round(b.FinalAltM + (b.PatternM - b.FinalM) * tan);
            b.GlideDeg = Math.Round(Math.Atan2(b.FinalAltM, b.FinalM) * 180 / Math.PI, 1);
            double fLat, fLon, cLat, cLon;
            Back(s, b.FinalM, out fLat, out fLon);
            Back(s, b.PatternM, out cLat, out cLon);
            b.Items.Add(new LandingItem(DoLandStart, cLat, cLon, 0, "start"));
            // LOITER_TO_ALT: p2 radius (positive = clockwise), p4 1 = leave on the tangent towards the next waypoint
            b.Items.Add(new LandingItem(LoiterToAlt, cLat, cLon, s.GroundRelM + b.PatternAltM, "pattern") { P2 = Math.Round(b.RadiusM), P4 = 1 });
            b.Items.Add(new LandingItem(Waypoint, fLat, fLon, s.GroundRelM + b.FinalAltM, "final"));
            b.Items.Add(new LandingItem(NavLand, s.Lat, s.Lon, s.GroundRelM, "touchdown") { P1 = Math.Max(15, p.AbortAltM) });
            b.Notes.Add("Circles down to " + b.PatternAltM + " m, " + b.PatternM + " m out, then a " + b.FinalM + " m final on a " + b.GlideDeg + "° glide at " + Math.Round(b.ApproachMs, 1) + " m/s.");
            b.Notes.Add("A go-around (DO_GO_AROUND, or throttle above LAND_ABORT_THR) climbs to " + Math.Max(15, p.AbortAltM) + " m and flies the block again from DO_LAND_START.");
            b.Notes.Add("RTL lands here only with RTL_AUTOLAND 1 (after circling home) or 2 (straight to the nearest DO_LAND_START).");
            return b;
        }

        private static LandingBlock Quad(LandingSite s, LandingProfile p)
        {
            var b = new LandingBlock { Airframe = "quad", Heading = Norm(s.HeadingDeg) };
            b.RadiusM = TurnRadius(p);
            b.ApproachMs = p.CruiseMs;
            b.FinalM = EntryM(p);
            b.FinalAltM = Math.Round(Math.Max(p.ApproachAltM > 0 ? p.ApproachAltM : 40, p.QRtlAltM + 10));
            b.PatternM = b.FinalM;
            b.PatternAltM = b.FinalAltM;
            double eLat, eLon;
            Back(s, b.FinalM, out eLat, out eLon);
            b.Items.Add(new LandingItem(DoLandStart, eLat, eLon, 0, "start"));
            b.Items.Add(new LandingItem(Waypoint, eLat, eLon, s.GroundRelM + b.FinalAltM, "final"));
            b.Items.Add(new LandingItem(VtolLand, s.Lat, s.Lon, s.GroundRelM, "touchdown"));
            b.Notes.Add("Enters " + b.FinalM + " m out at " + b.FinalAltM + " m heading into the landing, slows on the fixed-wing approach, then lands vertically.");
            b.Notes.Add("With Q_OPTIONS bit 16 set it changes to hover at the entry point and flies the rest as a multicopter.");
            b.Notes.Add("RTL lands vertically only with Q_RTL_MODE 1 or 3; RTL_AUTOLAND 2 uses this block.");
            return b;
        }

        private static LandingBlock Copter(LandingSite s, LandingProfile p)
        {
            var b = new LandingBlock { Airframe = "copter", Heading = Norm(s.HeadingDeg) };
            b.FinalAltM = Math.Round(p.ApproachAltM > 0 ? p.ApproachAltM : 20);
            b.PatternAltM = b.FinalAltM;
            b.Items.Add(new LandingItem(DoLandStart, s.Lat, s.Lon, 0, "start"));
            b.Items.Add(new LandingItem(Waypoint, s.Lat, s.Lon, s.GroundRelM + b.FinalAltM, "final") { P1 = 2 });
            b.Items.Add(new LandingItem(NavLand, s.Lat, s.Lon, s.GroundRelM, "touchdown") { P2 = p.PrecisionLand ? 1 : 0 });
            b.Notes.Add("Stops " + b.FinalAltM + " m over the pad for 2 s, then lands straight down (LAND_SPEED near the ground).");
            if (p.PrecisionLand)
                b.Notes.Add("Precision landing on the beacon: needs PLND_ENABLED and a target sensor; without a target it lands normally.");
            b.Notes.Add("Auto RTL mode and failsafes set to use DO_LAND_START fly the nearest block.");
            return b;
        }

        private static LandingBlock Surface(string af, LandingSite s, LandingProfile p)
        {
            var b = new LandingBlock { Airframe = af, Heading = Norm(s.HeadingDeg) };
            b.FinalM = Math.Max(10, p.GateM);
            b.ApproachMs = Math.Max(0.3, p.SlowMs);
            double gLat, gLon;
            Back(s, b.FinalM, out gLat, out gLon);
            // DO_CHANGE_SPEED p1 1 = ground speed, p2 m/s, p3 -1 = throttle unchanged
            b.Items.Add(new LandingItem(DoChangeSpeed, 0, 0, 0, "speed") { P1 = 1, P2 = Math.Round(b.ApproachMs, 1), P3 = -1 });
            b.Items.Add(new LandingItem(Waypoint, gLat, gLon, 0, "gate"));
            b.Items.Add(new LandingItem(Waypoint, s.Lat, s.Lon, 0, "touchdown"));
            b.Notes.Add("Slows to " + b.ApproachMs + " m/s, lines up at the gate " + b.FinalM + " m out, stops at the recovery point.");
            b.Notes.Add(af == "boat"
                ? "Set MIS_DONE_BEHAVE 1 so the boat keeps station there (LOITER) when the mission ends."
                : "The mission end holds it there (MIS_DONE_BEHAVE 0, HOLD).");
            return b;
        }

        /// <summary>
        /// Terrain along a flying block, as REL heights over the touchdown ground. Fails on any point of the pattern
        /// circle under clearanceM, or a point of the legs under half its planned height above the touchdown (the last
        /// 150 m before touchdown are not checked: the ground there is the landing area). Missing terrain fails, so a
        /// block is never called clear without data. siteGroundAmsl: the ground at the touchdown.
        /// </summary>
        public static bool TerrainClear(LandingBlock b, double siteGroundAmsl, double homeGroundAmsl, double clearanceM,
            Func<double, double, double?> terrain, out string why)
        {
            why = null;
            if (!Flies(b.Airframe))
                return true;
            var pts = b.Items.Where(x => x.Role != "start" && x.Role != "speed").ToList();
            var td = pts.Last();
            var pat = pts.FirstOrDefault(x => x.Role == "pattern");
            if (pat != null)
            {
                for (var i = 0; i < 24; i++)
                {
                    double la, lo;
                    ZoneGeo.Destination(pat.Lat, pat.Lon, i * 15, b.RadiusM, out la, out lo);
                    var g = terrain(la, lo);
                    if (!g.HasValue)
                    {
                        why = "no terrain data at the landing pattern";
                        return false;
                    }

                    var clear = homeGroundAmsl + pat.Alt - g.Value;
                    if (clear < clearanceM)
                    {
                        why = "the landing pattern circle is " + Math.Round(clear) + " m over the ground (needs " + clearanceM + " m)";
                        return false;
                    }
                }
            }

            for (var k = 0; k + 1 < pts.Count; k++)
            {
                LandingItem a = pts[k], c = pts[k + 1];
                var len = FlightActions.DistanceM(a.Lat, a.Lon, c.Lat, c.Lon);
                var n = Math.Max(1, (int)Math.Ceiling(len / 50));
                for (var j = 0; j <= n; j++)
                {
                    var f = (double)j / n;
                    double la = a.Lat + (c.Lat - a.Lat) * f, lo = a.Lon + (c.Lon - a.Lon) * f;
                    if (FlightActions.DistanceM(la, lo, td.Lat, td.Lon) < 150)
                        continue;
                    var g = terrain(la, lo);
                    if (!g.HasValue)
                    {
                        why = "no terrain data along the approach";
                        return false;
                    }

                    var alt = homeGroundAmsl + a.Alt + (c.Alt - a.Alt) * f;           // planned AMSL
                    var above = alt - siteGroundAmsl;                                   // planned height above the touchdown
                    if (alt - g.Value < Math.Max(5, 0.5 * above))
                    {
                        why = "the approach passes " + Math.Round(alt - g.Value) + " m over the ground " + Math.Round(FlightActions.DistanceM(la, lo, td.Lat, td.Lon)) + " m before touchdown";
                        return false;
                    }
                }
            }

            return true;
        }

        /// <summary>
        /// The order rule for a whole mission (commands in order, item 1 first): after the primary touchdown (the first
        /// NAV_LAND / VTOL_LAND / RTL the mission flies into), every flying item must sit in a block that starts with
        /// DO_LAND_START; anything else can never be reached. Returns the 1-based seqs that cannot be reached.
        /// </summary>
        public static List<int> Unreachable(IList<int> cmds)
        {
            var bad = new List<int>();
            var end = -1;
            for (var i = 0; i < cmds.Count; i++)
            {
                if (cmds[i] == NavLand || cmds[i] == VtolLand || cmds[i] == Rtl)
                {
                    end = i;
                    break;
                }
            }

            if (end < 0)
                return bad;
            var inBlock = false;
            for (var i = end + 1; i < cmds.Count; i++)
            {
                if (cmds[i] == DoLandStart)
                {
                    inBlock = true;
                    continue;
                }

                if (!inBlock)
                    bad.Add(i + 1);
                if (cmds[i] == NavLand || cmds[i] == VtolLand)
                    inBlock = false;
            }

            return bad;
        }

        // ------------------------------------------------------------------ helpers

        private static void Back(LandingSite s, double m, out double lat, out double lon)
        {
            ZoneGeo.Destination(s.Lat, s.Lon, s.HeadingDeg + 180, m, out lat, out lon);
        }

        private static double Up50(double m)
        {
            return Math.Ceiling(m / 50 - 1e-9) * 50;
        }

        public static double Norm(double d)
        {
            d %= 360;
            return d < 0 ? d + 360 : d;
        }
    }

    /// <summary>Where to land and on which heading (the aircraft's heading on final, i.e. into the wind).</summary>
    public sealed class LandingSite
    {
        public double Lat, Lon, HeadingDeg;
        /// <summary>Ground at the site less the ground at home: every height in the block is relative to home (frame 3).</summary>
        public double GroundRelM;
    }

    /// <summary>The figures the geometry comes from. FromParams fills them from the vehicle's parameters.</summary>
    public sealed class LandingProfile
    {
        public double CruiseMs = 20, ApproachMs, BankDeg = 30, LoiterRadiusM = 80, GlideDeg = 5, AbortAltM = 30;
        public double ApproachAltM, QRtlAltM = 15, QTransDecel = 2;
        public bool PrecisionLand;
        public double SlowMs = 1.5, GateM = 30;

        /// <summary>
        /// From parameters (old and new names): AIRSPEED_CRUISE / TRIM_ARSPD_CM, TECS_LAND_ARSPD, ROLL_LIMIT_DEG /
        /// LIM_ROLL_CD, WP_LOITER_RAD, Q_RTL_ALT, Q_TRANS_DECEL, PLND_ENABLED (copter), WP_SPEED / CRUISE_SPEED (rover).
        /// Missing ones keep the defaults.
        /// </summary>
        public static LandingProfile FromParams(IDictionary<string, double> p, string airframe)
        {
            var o = new LandingProfile();
            Func<string, double?> v = n => p != null && p.ContainsKey(n) ? p[n] : (double?)null;
            var cruise = v("AIRSPEED_CRUISE") ?? (v("TRIM_ARSPD_CM").HasValue ? v("TRIM_ARSPD_CM") / 100 : null);
            if (airframe == "copter")
                cruise = v("WPNAV_SPEED").HasValue ? v("WPNAV_SPEED") / 100 : null;
            if (cruise > 1)
                o.CruiseMs = cruise.Value;
            if (v("TECS_LAND_ARSPD") > 0)
                o.ApproachMs = v("TECS_LAND_ARSPD").Value;
            var roll = v("ROLL_LIMIT_DEG") ?? (v("LIM_ROLL_CD").HasValue ? v("LIM_ROLL_CD") / 100 : null);
            if (roll > 5)
                o.BankDeg = roll.Value;
            if (v("WP_LOITER_RAD").HasValue && Math.Abs(v("WP_LOITER_RAD").Value) > 1)
                o.LoiterRadiusM = Math.Abs(v("WP_LOITER_RAD").Value);
            if (v("Q_RTL_ALT") > 0)
                o.QRtlAltM = v("Q_RTL_ALT").Value;
            if (v("Q_TRANS_DECEL") > 0)
                o.QTransDecel = v("Q_TRANS_DECEL").Value;
            o.PrecisionLand = v("PLND_ENABLED") > 0;
            return o;
        }
    }

    public sealed class LandingItem
    {
        public int Cmd;
        public double Lat, Lon, Alt, P1, P2, P3, P4;
        public int Frame = 3;
        /// <summary>start · pattern · final · touchdown · speed · gate</summary>
        public string Role;

        public LandingItem(int cmd, double lat, double lon, double alt, string role)
        {
            Cmd = cmd;
            Lat = lat;
            Lon = lon;
            Alt = alt;
            Role = role;
        }
    }

    public sealed class LandingBlock
    {
        public string Airframe;
        public double Heading, RadiusM, ApproachMs, FinalM, FinalAltM, PatternM, PatternAltM, GlideDeg;
        public List<LandingItem> Items = new List<LandingItem>();
        public List<string> Notes = new List<string>();
    }
}
