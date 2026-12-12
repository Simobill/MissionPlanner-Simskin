using System;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// GO TO safety overlay: which map cells the vehicle cannot reach in a straight line at its present altitude.
    /// GO TO flies straight at the altitude it is given (the present one), so a cell is
    ///   '2' when the ground there plus the clearance is at or above that altitude (it would hit there),
    ///   '1' when the cell itself is clear but the straight path from the vehicle crosses such ground,
    ///   '0' when clear, '9' where there is no terrain data.
    /// Pure: terrain comes in as a function (metres AMSL, null where unknown).
    /// </summary>
    public static class GotoMask
    {
        public const int MaxCells = 96;

        /// <summary>
        /// Straight-line check for one GO TO or ORBIT: from the vehicle to the point, and for an orbit round the ring,
        /// at altAmsl. Null when clear; else why not. Terrain unknown along the way counts as clear (the reply says so
        /// in unknownNote). Samples every 30 m.
        /// </summary>
        public static string PathCheck(Func<double, double, double?> terrain, double vLat, double vLon, double tLat, double tLon,
            double altAmsl, double clearanceM, double orbitRadiusM, out string unknownNote)
        {
            unknownNote = null;
            var limit = altAmsl - Math.Max(0, clearanceM);
            int unknown = 0, total = 0;
            var mPerLat = 111195.0;
            var mPerLon = Math.Max(1, mPerLat * Math.Cos(vLat * Math.PI / 180));
            Func<double, double, string, string> at = (la, lo, where) =>
            {
                total++;
                var t = terrain(la, lo);
                if (!t.HasValue)
                {
                    unknown++;
                    return null;
                }

                return t.Value > limit
                    ? "ground " + Math.Round(t.Value) + " m AMSL " + where + " is above " + Math.Round(altAmsl) + " m less " + Math.Round(clearanceM) + " m clearance"
                    : null;
            };

            var dN = (tLat - vLat) * mPerLat;
            var dE = (tLon - vLon) * mPerLon;
            var len = Math.Sqrt(dN * dN + dE * dE);
            var n = Math.Max(1, (int)Math.Ceiling(len / 30));
            for (var k = 1; k <= n; k++)
            {
                var f = (double)k / n;
                var why = at(vLat + (tLat - vLat) * f, vLon + (tLon - vLon) * f, k == n ? "at the point" : Math.Round(len * f) + " m along the way");
                if (why != null)
                    return why;
            }

            if (orbitRadiusM > 0)
            {
                var steps = Math.Max(16, (int)Math.Ceiling(2 * Math.PI * orbitRadiusM / 30));
                for (var k = 0; k < steps; k++)
                {
                    var a = 2 * Math.PI * k / steps;
                    var why = at(tLat + orbitRadiusM * Math.Cos(a) / mPerLat, tLon + orbitRadiusM * Math.Sin(a) / mPerLon, "on the orbit ring");
                    if (why != null)
                        return why;
                }
            }

            if (unknown > 0)
                unknownNote = unknown == total ? "no terrain data: not checked" : "no terrain data for part of the way";
            return null;
        }

        public static string Compute(Func<double, double, double?> terrain, double south, double west, double north, double east,
            double vLat, double vLon, double altAmsl, double clearanceM, int nx, int ny)
        {
            nx = Math.Max(4, Math.Min(MaxCells, nx));
            ny = Math.Max(4, Math.Min(MaxCells, ny));
            var dLat = (north - south) / ny;
            var dLon = (east - west) / nx;
            var limit = altAmsl - Math.Max(0, clearanceM);

            // terrain at cell centres, row 0 = north
            var t = new double[ny, nx];
            var known = new bool[ny, nx];
            for (var r = 0; r < ny; r++)
            for (var c = 0; c < nx; c++)
            {
                var a = terrain(north - (r + 0.5) * dLat, west + (c + 0.5) * dLon);
                known[r, c] = a.HasValue;
                t[r, c] = a ?? 0;
            }

            Func<double, double, int> high = (la, lo) =>
            {
                var r = (int)Math.Floor((north - la) / dLat);
                var c = (int)Math.Floor((lo - west) / dLon);
                if (r < 0 || c < 0 || r >= ny || c >= nx)
                {
                    var a = terrain(la, lo); // outside the view: ask the terrain source directly
                    return a.HasValue && a.Value > limit ? 1 : 0;
                }

                return known[r, c] && t[r, c] > limit ? 1 : 0;
            };

            var outp = new char[nx * ny];
            var stepDeg = Math.Min(Math.Abs(dLat), Math.Abs(dLon)) / 2;
            for (var r = 0; r < ny; r++)
            for (var c = 0; c < nx; c++)
            {
                var i = r * nx + c;
                if (!known[r, c])
                {
                    outp[i] = '9';
                    continue;
                }

                if (t[r, c] > limit)
                {
                    outp[i] = '2';
                    continue;
                }

                var la = north - (r + 0.5) * dLat;
                var lo = west + (c + 0.5) * dLon;
                var dla = la - vLat;
                var dlo = lo - vLon;
                var n = (int)Math.Ceiling(Math.Max(Math.Abs(dla), Math.Abs(dlo)) / stepDeg);
                var blocked = false;
                for (var k = 1; k < n && !blocked; k++)
                {
                    var f = (double)k / n;
                    blocked = high(vLat + dla * f, vLon + dlo * f) == 1;
                }

                outp[i] = blocked ? '1' : '0';
            }

            return new string(outp);
        }
    }
}
