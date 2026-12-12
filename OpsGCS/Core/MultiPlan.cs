using System;
using System.Collections.Generic;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// Several-vehicle rules (interim, until swarm behaviour moves to onboard Lua scripts): GO TO spreads the vehicles
    /// on a ring round the point, RETURN stacks their altitudes, START is staggered. Pure.
    /// </summary>
    public static class MultiPlan
    {
        /// <summary>
        /// Slots for n vehicles round a point: one vehicle gets the point itself; more go on a ring whose neighbours
        /// are at least spacingM apart (radius at least spacingM), the first due north, then clockwise.
        /// </summary>
        public static List<double[]> SpreadSlots(double lat, double lon, int n, double spacingM)
        {
            var o = new List<double[]>();
            if (n <= 0)
                return o;
            if (n == 1)
            {
                o.Add(new[] { lat, lon });
                return o;
            }

            spacingM = Math.Max(10, spacingM);
            // chord between neighbours = 2 R sin(pi / n) >= spacing
            var r = Math.Max(spacingM, spacingM / (2 * Math.Sin(Math.PI / n)));
            var mLat = 111195.0;
            var mLon = Math.Max(1, mLat * Math.Cos(lat * Math.PI / 180));
            for (var i = 0; i < n; i++)
            {
                var a = 2 * Math.PI * i / n;
                o.Add(new[] { lat + r * Math.Cos(a) / mLat, lon + r * Math.Sin(a) / mLon });
            }

            return o;
        }

        public static double RingRadius(int n, double spacingM)
        {
            spacingM = Math.Max(10, spacingM);
            return n <= 1 ? 0 : Math.Max(spacingM, spacingM / (2 * Math.Sin(Math.PI / n)));
        }

        /// <summary>Return altitudes: the first vehicle at baseM, each next one stepM higher.</summary>
        public static double StackAlt(double baseM, int index, double stepM)
        {
            return baseM + Math.Max(0, index) * Math.Max(0, stepM);
        }

        /// <summary>Seconds after the first START at which vehicle index starts.</summary>
        public static double StaggerSec(int index, double intervalSec)
        {
            return Math.Max(0, index) * Math.Max(0, intervalSec);
        }
    }
}
