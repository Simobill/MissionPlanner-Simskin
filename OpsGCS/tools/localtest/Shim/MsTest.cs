using System;
using System.Collections;
using System.Linq;
using System.Reflection;
namespace Microsoft.VisualStudio.TestTools.UnitTesting
{
    [AttributeUsage(AttributeTargets.Class)] public class TestClassAttribute : Attribute { }
    [AttributeUsage(AttributeTargets.Method)] public class TestMethodAttribute : Attribute { }
    [AttributeUsage(AttributeTargets.Method)] public class TestInitializeAttribute : Attribute { }
    [AttributeUsage(AttributeTargets.Method)] public class DataTestMethodAttribute : TestMethodAttribute { }
    [AttributeUsage(AttributeTargets.Method, AllowMultiple = true)] public class DataRowAttribute : Attribute { public object[] Data; public DataRowAttribute(params object[] d) { Data = d; } }
    public class AssertFailedException : Exception { public AssertFailedException(string m) : base(m) { } }
    public static class Assert
    {
        static void F(string m) { throw new AssertFailedException(m); }
        public static void IsTrue(bool c, string m = null, params object[] a) { if (!c) F("IsTrue failed. " + m); }
        public static void IsFalse(bool c, string m = null, params object[] a) { if (c) F("IsFalse failed. " + m); }
        public static void IsNull(object o, string m = null, params object[] a) { if (o != null) F("IsNull failed: " + o + " " + m); }
        public static void IsNotNull(object o, string m = null, params object[] a) { if (o == null) F("IsNotNull failed. " + m); }
        public static void AreEqual<T>(T e, T a, string m = null, params object[] x) { if (!Equals(e, a)) F("AreEqual failed. Expected:<" + e + ">. Actual:<" + a + ">. " + m); }
        public static void AreEqual(double e, double a, double d, string m = null) { if (Math.Abs(e - a) > d) F("AreEqual failed. Expected:<" + e + ">. Actual:<" + a + "> (±" + d + "). " + m); }
        public static void AreEqual(float e, float a, float d, string m = null) { if (Math.Abs(e - a) > d) F("AreEqual failed. Expected:<" + e + ">. Actual:<" + a + ">. " + m); }
        public static void AreEqual(object e, object a, string m = null) { if (!Equals(e, a)) F("AreEqual failed. Expected:<" + e + ">. Actual:<" + a + ">. " + m); }
        public static void AreNotEqual<T>(T e, T a, string m = null) { if (Equals(e, a)) F("AreNotEqual failed. " + m); }
        public static void AreSame(object e, object a, string m = null) { if (!ReferenceEquals(e, a)) F("AreSame failed. " + m); }
        public static void Fail(string m = null) { F("Fail. " + m); }
        public static void Inconclusive(string m = null) { F("Inconclusive. " + m); }
        public static T ThrowsException<T>(Action a, string m = null) where T : Exception { try { a(); } catch (T e) { return e; } catch (Exception e) { F("Wrong exception " + e.GetType().Name + " " + m); } F("No exception. " + m); return null; }
        public static T ThrowsException<T>(Func<object> a, string m = null) where T : Exception { return ThrowsException<T>(() => { a(); }, m); }
    }
    public static class CollectionAssert
    {
        public static void AreEqual(ICollection e, ICollection a, string m = null) { if (!e.Cast<object>().SequenceEqual(a.Cast<object>())) throw new AssertFailedException("CollectionAssert.AreEqual failed. " + m + " expected [" + string.Join(",", e.Cast<object>()) + "] actual [" + string.Join(",", a.Cast<object>()) + "]"); }
        public static void AreEquivalent(ICollection e, ICollection a, string m = null) { if (!e.Cast<object>().OrderBy(x => x?.ToString()).SequenceEqual(a.Cast<object>().OrderBy(x => x?.ToString()))) throw new AssertFailedException("AreEquivalent failed. " + m); }
        public static void Contains(ICollection c, object o, string m = null) { if (!c.Cast<object>().Contains(o)) throw new AssertFailedException("Contains failed. " + m); }
        public static void DoesNotContain(ICollection c, object o, string m = null) { if (c.Cast<object>().Contains(o)) throw new AssertFailedException("DoesNotContain failed. " + m); }
    }
    public static class StringAssert
    {
        public static void Contains(string s, string sub, string m = null) { if (s == null || !s.Contains(sub)) throw new AssertFailedException("StringAssert.Contains failed: '" + sub + "' not in '" + s + "'. " + m); }
        public static void StartsWith(string s, string sub, string m = null) { if (s == null || !s.StartsWith(sub)) throw new AssertFailedException("StartsWith failed. " + m); }
    }
}
public static class Runner
{
    public static int Main(string[] args)
    {
        int pass = 0, fail = 0;
        foreach (var t in typeof(Runner).Assembly.GetTypes().Where(t => t.GetCustomAttribute<Microsoft.VisualStudio.TestTools.UnitTesting.TestClassAttribute>() != null).OrderBy(t => t.Name))
        {
            if (args.Length > 0 && !args.Any(a => t.Name.Contains(a))) continue;
            foreach (var m in t.GetMethods().Where(m => m.GetCustomAttribute<Microsoft.VisualStudio.TestTools.UnitTesting.TestMethodAttribute>() != null))
            {
                var rows = m.GetCustomAttributes<Microsoft.VisualStudio.TestTools.UnitTesting.DataRowAttribute>().ToList();
                foreach (var row in rows.Count == 0 ? new object[][] { null } : rows.Select(r => r.Data).ToArray())
                {
                    try
                    {
                        var o = Activator.CreateInstance(t);
                        foreach (var i in t.GetMethods().Where(x => x.GetCustomAttribute<Microsoft.VisualStudio.TestTools.UnitTesting.TestInitializeAttribute>() != null)) i.Invoke(o, null);
                        var ex = m.GetCustomAttribute<Microsoft.VisualStudio.TestTools.UnitTesting.ExpectedExceptionAttribute>();
                        try { m.Invoke(o, row); if (ex != null) throw new Exception("expected " + ex.T.Name); }
                        catch (TargetInvocationException tie) when (ex != null && ex.T.IsInstanceOfType(tie.InnerException)) { }
                        foreach (var c in t.GetMethods().Where(x => x.GetCustomAttribute<Microsoft.VisualStudio.TestTools.UnitTesting.TestCleanupAttribute>() != null)) c.Invoke(o, null);
                        pass++;
                    }
                    catch (Exception e) { fail++; Console.WriteLine("FAIL " + t.Name + "." + m.Name + ": " + (e.InnerException ?? e).Message.Split('\n')[0]); }
                }
            }
        }
        Console.WriteLine("Passed " + pass + ", failed " + fail);
        return fail == 0 ? 0 : 1;
    }
}
