using System;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// Where an aircraft can circle to get away from terrain ahead (decision 14 Dec): the tightest circle it can fly at
    /// its maximum bank, r = V² / (g·tan φ) plus 20 %, placed beside the track on the left or the right. Pure: the
    /// caller supplies terrain.
    /// </summary>
    public static class TerrainEscape
    {
        public static double RadiusM(double speedMs, double bankDeg)
        {
            bankDeg = Math.Max(5, Math.Min(80, bankDeg));
            return Math.Max(30, 1.2 * speedMs * speedMs / (9.81 * Math.Tan(bankDeg * Math.PI / 180)));
        }

        /// <summary>
        /// The side whose circle keeps at least clearanceM between the present altitude and the terrain all round,
        /// with the larger margin. False when neither does, or terrain is missing on both.
        /// </summary>
        public static bool Circle(double lat, double lon, double altAmsl, double courseDeg, double speedMs, double bankDeg, double clearanceM,
            Func<double, double, double?> terrain, out double cLat, out double cLon, out double radius)
        {
            radius = RadiusM(speedMs, bankDeg);
            cLat = cLon = 0;
            var found = false;
            var best = double.MinValue;
            foreach (var side in new[] { 90.0, -90.0 })
            {
                double la, lo;
                ZoneGeo.Destination(lat, lon, courseDeg + side, radius, out la, out lo);
                var worst = double.MaxValue;
                var ok = true;
                for (var i = 0; i < 24; i++)
                {
                    double pa, po;
                    ZoneGeo.Destination(la, lo, i * 15, radius, out pa, out po);
                    var g = terrain(pa, po);
                    if (!g.HasValue)
                    {
                        ok = false;   // no terrain data: not proven clear
                        break;
                    }

                    worst = Math.Min(worst, altAmsl - g.Value);
                }

                if (ok && worst >= clearanceM && worst > best)
                {
                    best = worst;
                    cLat = la;
                    cLon = lo;
                    found = true;
                }
            }

            return found;
        }
    }
}
