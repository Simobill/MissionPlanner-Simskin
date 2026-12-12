using System;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>Camera settings (opsgcs.json "Camera"). Defaults stand in until the real camera specs are entered.</summary>
    public class CameraConfig
    {
        /// <summary>Full field of view of the camera, degrees (a cone: the gimbal's roll is not known).</summary>
        public double FovDeg { get; set; } = 60;

        /// <summary>False while FovDeg is the stand-in default; set true once the real camera's figure is entered.</summary>
        public bool SpecsEntered { get; set; } = false;

        /// <summary>Longest distance the camera footprint is computed to, metres.</summary>
        public double MaxRangeM { get; set; } = 15000;

        /// <summary>Recompute when the vehicle moves this far or changes altitude by this much, metres.</summary>
        public double RecomputeMoveM { get; set; } = 60;
    }

    /// <summary>
    /// What a camera on the vehicle, pointed at a ground point, can see: the terrain viewshed from the vehicle cut
    /// to the cone of the camera's field of view around the line to the point. Cells inside the cone that terrain
    /// hides stay Masked, so the hidden ground in the picture shows too. Pure; the caller supplies SRTM.
    /// </summary>
    public static class CameraView
    {
        private const double MetresPerDegLat = 111320.0;

        /// <summary>Camera pitch assumed when the gimbal reports no attitude (degrees, negative = down).</summary>
        public const double DefaultPitchDeg = -30;

        /// <summary>
        /// Where the camera's centre line meets the ground, for a gimbal with no camera point (ROI): along the
        /// world yaw, at the depression angle, over ground taken as flat at the height below the vehicle. At or above
        /// -2° (horizon) the point is set at the maximum range. Pure.
        /// </summary>
        public static void Boresight(double obsLat, double obsLon, double obsAmsl, double groundBelow, double yawDeg, double pitchDeg,
            double maxRangeM, out double lat, out double lon)
        {
            var agl = Math.Max(1, obsAmsl - groundBelow);
            var d = pitchDeg < -2 ? agl / Math.Tan(-pitchDeg * Math.PI / 180) : maxRangeM;
            d = Math.Max(30, Math.Min(maxRangeM, d));
            var az = yawDeg * Math.PI / 180;
            var mPerDegLon = Math.Max(1, MetresPerDegLat * Math.Cos(obsLat * Math.PI / 180));
            lat = obsLat + d * Math.Cos(az) / MetresPerDegLat;
            lon = obsLon + d * Math.Sin(az) / mPerDegLon;
        }

        public static ViewshedResult Compute(double obsLat, double obsLon, double obsAmsl, double roiLat, double roiLon, double roiGround,
            double fovDeg, double maxRangeM, double refractionK, Func<double, double, double?> terrain)
        {
            var distM = Viewshed.DistanceM(obsLat, obsLon, roiLat, roiLon);
            // the cone's far edge lies beyond the point; at shallow angles it runs to the horizon, so cap it
            var radius = Math.Max(1000, Math.Min(distM * 1.6 + 300, maxRangeM));
            var cell = Math.Max(25, radius / 160);
            var vs = Viewshed.Compute(new ViewshedRequest
            {
                ObserverLat = obsLat, ObserverLon = obsLon, ObserverAmsl = obsAmsl, RadiusM = radius, CellM = cell, TargetAgl = 0,
                RefractionK = refractionK
            }, terrain);
            Clip(vs, obsLat, obsLon, obsAmsl, roiLat, roiLon, roiGround, fovDeg, cell, terrain);
            return vs;
        }

        /// <summary>Sets every cell outside the camera cone to Outside and recounts.</summary>
        public static void Clip(ViewshedResult vs, double obsLat, double obsLon, double obsAmsl, double roiLat, double roiLon, double roiGround,
            double fovDeg, double cell, Func<double, double, double?> terrain)
        {
            var n = vs.Size;
            var c = n / 2;
            var mPerDegLon = Math.Max(1, MetresPerDegLat * Math.Cos(obsLat * Math.PI / 180));
            // boresight in local east / north / up metres from the vehicle
            var bx = (roiLon - obsLon) * mPerDegLon;
            var by = (roiLat - obsLat) * MetresPerDegLat;
            var bz = roiGround - obsAmsl;
            var bl = Math.Sqrt(bx * bx + by * by + bz * bz);
            if (bl < 1e-6)
                return;
            var cosHalf = Math.Cos(Math.Max(1, Math.Min(179, fovDeg)) / 2 * Math.PI / 180);
            vs.Visible = vs.Masked = vs.Unknown = 0;
            for (var row = 0; row < n; row++)
            {
                for (var col = 0; col < n; col++)
                {
                    var idx = row * n + col;
                    var k = (ViewshedCell)vs.Cells[idx];
                    if (k == ViewshedCell.Outside)
                        continue;
                    var ex = (col - c) * cell;
                    var ny = (c - row) * cell;
                    var lat = obsLat + ny / MetresPerDegLat;
                    var lon = obsLon + ex / mPerDegLon;
                    var g = terrain(lat, lon);
                    var ez = (g ?? roiGround) - obsAmsl;
                    var vl = Math.Sqrt(ex * ex + ny * ny + ez * ez);
                    if (vl < 1e-6 || (ex * bx + ny * by + ez * bz) / (vl * bl) < cosHalf)
                    {
                        vs.Cells[idx] = (byte)ViewshedCell.Outside;
                        continue;
                    }

                    switch (k)
                    {
                        case ViewshedCell.Visible: vs.Visible++; break;
                        case ViewshedCell.Masked: vs.Masked++; break;
                        case ViewshedCell.Unknown: vs.Unknown++; break;
                    }
                }
            }
        }
    }
}
