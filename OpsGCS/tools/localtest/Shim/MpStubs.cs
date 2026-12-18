using System;
using System.Collections.Generic;
namespace MissionPlanner.Utilities
{
    // Local test stubs: only what OpsGCS/Core touches. Grid itself is not run here (CI runs the real one).
    public class PointLatLngAlt
    {
        public double Lat, Lng, Alt; public string Tag = "";
        public PointLatLngAlt() { }
        public PointLatLngAlt(double lat, double lng, double alt = 0, string tag = "") { Lat = lat; Lng = lng; Alt = alt; Tag = tag; }
    }
    public static class Grid
    {
        public enum StartPosition { Home, BottomLeft, TopLeft, BottomRight, TopRight, Point }
        public static PointLatLngAlt StartPointLatLngAlt = new PointLatLngAlt();
        public static List<PointLatLngAlt> CreateGrid(List<PointLatLngAlt> p, params object[] rest) { throw new NotImplementedException("Grid stub"); }
        public static List<PointLatLngAlt> CreateRotary(List<PointLatLngAlt> p, params object[] rest) { throw new NotImplementedException("Grid stub"); }
    }
}
namespace Microsoft.VisualStudio.TestTools.UnitTesting
{
    [AttributeUsage(AttributeTargets.Method)] public class TestCleanupAttribute : Attribute { }
    [AttributeUsage(AttributeTargets.Method)] public class ExpectedExceptionAttribute : Attribute { public Type T; public ExpectedExceptionAttribute(Type t) { T = t; } }
}
namespace MissionPlanner { public static class Branding { public static string ProductName = "HCDI GCS"; } }
