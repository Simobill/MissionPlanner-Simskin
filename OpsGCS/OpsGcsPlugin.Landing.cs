using System;
using System.Collections.Generic;
using System.Globalization;
using MissionPlanner.ArduPilot;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.Utilities;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Automatic landing block (17 Dec). LAND on a fixed-wing plane whose mission has no DO_LAND_START: the
    /// host builds the plane's landing block at home (Core/LandingBlocks: into the wind, else the way it comes in; sized
    /// from its own parameters), proves it clear of terrain (other headings tried, 30° steps), appends it to the mission
    /// on the vehicle and then sends DO_LAND_START. The operator confirmed LAND for that vehicle, and the confirmation
    /// says this happens (app.js landPlan). Nothing is written when the block cannot be proven clear.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private const double LandingClearanceM = 30;
        private const int LandingMaxItems = 718;
        private readonly object _injectLock = new object();

        /// <summary>
        /// One plane at a time: LAND on a selection asks for several blocks at once, and only one mission transfer can
        /// run. Waits for a transfer already running (up to 90 s) instead of sending that plane home without a landing.
        /// </summary>
        private string InjectLanding(MAVLinkInterface port, MAVState mav, out string why)
        {
            lock (_injectLock)
            {
                for (var i = 0; _planBusy && i < 180; i++)
                    System.Threading.Thread.Sleep(500);
                return InjectLandingNow(port, mav, out why);
            }
        }

        /// <summary>Adds the block and returns what it is, or null with why it was not added.</summary>
        private string InjectLandingNow(MAVLinkInterface port, MAVState mav, out string why)
        {
            why = null;
            if (_planBusy)
            {
                why = "a mission transfer is already running";
                return null;
            }

            var cs = mav.cs;
            var home = cs.HomeLocation;
            if (home == null || (Math.Abs(home.Lat) < 1e-6 && Math.Abs(home.Lng) < 1e-6))
            {
                why = "no home position";
                return null;
            }

            var pars = new Dictionary<string, double>();
            try
            {
                if (mav.param != null)
                    foreach (var n in LandingParamNames)
                        if (mav.param.ContainsKey(n))
                            pars[n] = mav.param[n].Value;
            }
            catch
            {
                // no parameters: the block uses its defaults
            }

            var prof = LandingProfile.FromParams(pars, "fw");
            var ms = CurrentState.multiplierspeed > 0 ? CurrentState.multiplierspeed : 1f;
            var comingIn = FlightActions.BearingDeg(cs.lat, cs.lng, home.Lat, home.Lng);
            var h0 = LandingBlocks.Heading(cs.wind_dir, cs.wind_vel / ms, comingIn);
            LandingBlock blk = null;
            foreach (var off in new[] { 0, 30, -30, 60, -60, 90, -90, 180 })
            {
                var b = LandingBlocks.Build("fw", new LandingSite { Lat = home.Lat, Lon = home.Lng, HeadingDeg = h0 + off }, prof);
                string w;
                // heights are relative to home, so home's own altitude is the ground at the touchdown
                if (LandingBlocks.TerrainClear(b, home.Alt, home.Alt, LandingClearanceM, TerrainOrNull, out w))
                {
                    blk = b;
                    break;
                }

                why = w;
            }

            if (blk == null)
            {
                why = "no heading at home is clear of terrain (" + why + ")";
                return null;
            }

            _planBusy = true;
            try
            {
                var sysid = mav.sysid;
                var compid = mav.compid;
                var list = mav_mission.download(port, sysid, compid, MAVLink.MAV_MISSION_TYPE.MISSION, (p, t) => { })
                    .GetAwaiter().GetResult();
                if (list.Count == 0)
                    list.Add(new Locationwp { id = 16, frame = 0, lat = home.Lat, lng = home.Lng, alt = (float)home.Alt });
                foreach (var w in list)
                {
                    if (w.id == (ushort)MAVLink.MAV_CMD.DO_LAND_START)
                    {
                        why = "the mission already has a DO_LAND_START, but the vehicle did not take it";
                        return null;
                    }
                }

                if (list.Count + blk.Items.Count > LandingMaxItems)
                {
                    why = "the mission is full";
                    return null;
                }

                var first = list.Count;
                foreach (var x in blk.Items)
                {
                    list.Add(new Locationwp
                    {
                        id = (ushort)x.Cmd, frame = (byte)x.Frame, lat = x.Lat, lng = x.Lon, alt = (float)x.Alt,
                        p1 = (float)x.P1, p2 = (float)x.P2, p3 = (float)x.P3, p4 = (float)x.P4
                    });
                }

                mav_mission.upload(port, sysid, compid, MAVLink.MAV_MISSION_TYPE.MISSION, list, (p, t) => { })
                    .GetAwaiter().GetResult();
                return string.Format(CultureInfo.InvariantCulture,
                    "landing block added as items {0}–{1} (lands on {2:000}°, circles down {3:0} m out to {4:0} m, {5:0} m final)",
                    first, first + blk.Items.Count - 1, blk.Heading, blk.PatternM, blk.PatternAltM, blk.FinalM);
            }
            catch (Exception ex)
            {
                why = "mission write failed: " + (ex.InnerException ?? ex).Message;
                return null;
            }
            finally
            {
                _planBusy = false;
            }
        }
    }
}
