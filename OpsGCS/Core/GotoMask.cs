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
