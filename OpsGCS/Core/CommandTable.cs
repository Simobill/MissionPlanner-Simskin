using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// commands.json: the translation from operational verbs (START, HOLD, RETURN, ...) to what each vehicle type
    /// is actually sent. Editable outside the GCS like fleet.json; unknown fields are kept.
    ///
    /// A verb:  { "label", "from": [task states it is valid from], "expect": [states that show it took effect],
    ///            "args": ["lat","lon","alt",...], "by": { "Plane": plan, "Copter": plan, "Rover": plan, "Other": plan } }
    /// A plan:  { "steps": [step, ...], "orElse": [step, ...] }  (orElse runs when a step is refused)
    /// A step, one of:
    ///   { "mode": "RTL" }                                  set a flight mode ("$hold": the mode that holds this vehicle here)
    ///   { "cmd": "MISSION_START", "p": [0,0,0,0,0,0,0] }   COMMAND_LONG; a "p" entry may be "$lat", "$lon", "$alt", "$wp", "$value"
    ///   { "wp": 1 } or { "wp": "$wp" }                     MISSION_SET_CURRENT
    ///   { "act": "goto" }                                  one of the GCS's own actions (goto, orbit, roi, alt, speed, ...)
    ///   { "pause": true } / { "resume": true }             the GCS's pause / resume (pause command, else hold mode)
    ///   { "if": "pausedHere", "then": [steps], "else": [steps] }   conditions: pausedHere, airborne
    /// Pure apart from Load / Save.
    /// </summary>
    public class CommandTable
    {
        public const string FileName = "commands.json";

        public JObject Verbs { get; private set; } = new JObject();
        public string LoadError { get; private set; }

        /// <summary>The shipped table's version. A file on disk with a lower one is replaced (and kept as a .bak).</summary>
        public const int ShippedVersion = 3;

        /// <summary>A mode step that the host turns into the vehicle's own hold mode (HoldLogic.HoldMode).</summary>
        public const string HoldModeToken = "$hold";

        /// <summary>Set when Load replaced an older file: what happened, for the alerts.</summary>
        public string Upgraded { get; private set; }
        public string Path { get; private set; }

        public CommandTable(string path)
        {
            Path = path;
            Verbs = (JObject)Default()["verbs"];
        }

        public void Load()
        {
            LoadError = null;
            Upgraded = null;
            try
            {
                if (Path == null)
                    return;
                if (!File.Exists(Path))
                {
                    Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path));
                    File.WriteAllText(Path, Default().ToString(Formatting.Indented));
                    Verbs = (JObject)Default()["verbs"];
                    return;
                }

                var o = JObject.Parse(File.ReadAllText(Path));
                var v = o["verbs"] as JObject;
                if (v == null)
                    throw new FormatException("no \"verbs\" object");
                var why = Validate(v);
                if (why != null)
                    throw new FormatException(why);
                var fileVer = o.Value<int?>("version") ?? 1;
                if (fileVer < ShippedVersion)
                {
                    // a valid but older table: keep it beside, and take the shipped one (new verbs and fixes)
                    var bak = Path + ".v" + fileVer + ".bak";
                    File.Copy(Path, bak, true);
                    File.WriteAllText(Path, Default().ToString(Formatting.Indented));
                    Upgraded = "commands.json updated to version " + ShippedVersion + "; the old one is kept as " + System.IO.Path.GetFileName(bak);
                    v = (JObject)Default()["verbs"];
                }

                Verbs = v;
            }
            catch (Exception ex)
            {
                LoadError = ex.Message; // keep the last good table
            }
        }

        /// <summary>Null when every step of every plan is one the executor knows, else what is wrong.</summary>
        public static string Validate(JObject verbs)
        {
            foreach (var p in verbs.Properties())
            {
                var by = p.Value["by"] as JObject;
                if (by == null)
                    return "verb '" + p.Name + "' has no \"by\"";
                foreach (var c in by.Properties())
                {
                    var plan = c.Value as JObject;
                    if (plan == null || !(plan["steps"] is JArray))
                        return p.Name + "." + c.Name + ": no \"steps\" list";
                    var bad = BadStep(plan["steps"]) ?? BadStep(plan["orElse"]);
                    if (bad != null)
                        return p.Name + "." + c.Name + ": " + bad;
                }
            }

            return null;
        }

        private static string BadStep(JToken steps)
        {
            if (steps == null)
                return null;
            if (!(steps is JArray))
                return "steps must be a list";
            foreach (var s in steps.OfType<JObject>())
            {
                if (s["mode"] != null || s["wp"] != null || s["act"] != null || s["pause"] != null || s["resume"] != null)
                    continue;
                if (s["cmd"] != null)
                {
                    MAVLink.MAV_CMD id;
                    if (!Enum.TryParse((string)s["cmd"], true, out id))
                        return "unknown MAV_CMD '" + (string)s["cmd"] + "'";
                    continue;
                }

                if (s["if"] != null)
                {
                    var b = BadStep(s["then"]) ?? BadStep(s["else"]);
                    if (b != null)
                        return b;
                    continue;
                }

                return "unknown step " + s.ToString(Formatting.None);
            }

            return null;
        }

        /// <summary>What a verb means for one vehicle right now.</summary>
        public class Resolved
        {
            public string Verb, Label;
            public bool Ok;
            public string Why;        // when not Ok
            public JArray Steps = new JArray(), OrElse = new JArray();
            public string Sends;      // "mode AUTO, then MISSION_START"
            public TaskStateKind[] Expect = new TaskStateKind[0];
        }

        public Resolved Resolve(string verb, VehicleClass cls, TaskStateKind state, bool pausedHere, bool airborne)
        {
            var r = new Resolved { Verb = verb };
            var v = Verbs[verb] as JObject;
            if (v == null)
            {
                r.Why = "no verb '" + verb + "' in " + FileName;
                return r;
            }

            r.Label = (string)v["label"] ?? verb.ToUpperInvariant();
            r.Expect = States(v["expect"]);
            var plan = (v["by"] as JObject)?[cls.ToString()] as JObject ?? (v["by"] as JObject)?["Other"] as JObject;
            if (plan == null)
            {
                r.Why = "not offered for " + cls.ToString().ToLowerInvariant() + "s";
                return r;
            }

            var from = States(v["from"]);
            if (from.Length > 0 && !from.Contains(state))
            {
                r.Why = "not from " + Words(state) + (v["hint"] != null ? ": " + (string)v["hint"] : "");
                return r;
            }

            r.Steps = Flatten(plan["steps"] as JArray, pausedHere, airborne);
            r.OrElse = Flatten(plan["orElse"] as JArray, pausedHere, airborne);
            r.Sends = Describe(r.Steps) + (r.OrElse.Count > 0 ? "; if refused: " + Describe(r.OrElse) : "");
            r.Ok = r.Steps.Count > 0;
            if (!r.Ok)
                r.Why = "nothing to send";
            return r;
        }

        /// <summary>Picks the then / else branches of "if" steps for this vehicle now.</summary>
        public static JArray Flatten(JArray steps, bool pausedHere, bool airborne)
        {
            var o = new JArray();
            foreach (var s in (steps ?? new JArray()).OfType<JObject>())
            {
                if (s["if"] == null)
                {
                    o.Add(s);
                    continue;
                }

                var c = (string)s["if"];
                var yes = c == "pausedHere" ? pausedHere : c == "airborne" ? airborne : false;
                foreach (var x in Flatten((yes ? s["then"] : s["else"]) as JArray, pausedHere, airborne))
                    o.Add(x);
            }

            return o;
        }

        public static string Describe(JArray steps)
        {
            return string.Join(", then ", steps.OfType<JObject>().Select(DescribeStep));
        }

        public static string DescribeStep(JObject s)
        {
            if (s["mode"] != null)
                return (string)s["mode"] == HoldModeToken ? "the hold mode (plane LOITER, copter BRAKE, rover HOLD)" : "mode " + ((string)s["mode"]).ToUpperInvariant();
            if (s["cmd"] != null)
            {
                var p = s["p"] as JArray;
                var n = p == null ? 0 : LastNonZero(p);
                var ps = n == 0 ? "" : " " + string.Join(" ", p.Select(x => x.Type == JTokenType.String ? (string)x : x.ToString()).Take(n));
                return (string)s["cmd"] + ps;
            }

            if (s["wp"] != null)
                return "MISSION_SET_CURRENT " + s["wp"];
            if (s["act"] != null)
                return "GCS " + ((string)s["act"]).ToUpperInvariant() + " (" + ActWhat((string)s["act"]) + ")";
            if (s["pause"] != null)
                return "DO_PAUSE_CONTINUE 0, else the hold mode";
            if (s["resume"] != null)
                return "undo the pause (continue, previous mode or last GO TO)";
            return s.ToString(Formatting.None);
        }

        private static int LastNonZero(JArray p)
        {
            var n = 0;
            for (var i = 0; i < p.Count; i++)
                if (p[i].Type == JTokenType.String || Math.Abs(p[i].Value<double>()) > 1e-9)
                    n = i + 1;
            return n;
        }

        private static string ActWhat(string act)
        {
            switch (act)
            {
                case "goto": return "GUIDED to the point";
                case "orbit": return "loiter / DO_ORBIT round the point";
                case "roi": return "DO_SET_ROI_LOCATION";
                case "alt": return "change altitude";
                case "land": return "QuadPlane QLAND · plane DO_LAND_START to its mission landing · copter LAND";
                case "speed": return "DO_CHANGE_SPEED";
                default: return act;
            }
        }

        public static TaskStateKind[] States(JToken t)
        {
            var o = new List<TaskStateKind>();
            foreach (var x in (t as JArray ?? new JArray()))
            {
                TaskStateKind k;
                if (Enum.TryParse((string)x, true, out k))
                    o.Add(k);
            }

            return o.ToArray();
        }

        public static string Words(TaskStateKind k)
        {
            switch (k)
            {
                case TaskStateKind.GoingTo: return "GOING TO";
                default: return k.ToString().ToUpperInvariant();
            }
        }

        /// <summary>A "p" entry: a number, or $lat / $lon / $alt / $wp / $value from the verb's arguments.</summary>
        public static float Param(JToken t, IDictionary<string, double> args)
        {
            if (t == null)
                return 0;
            if (t.Type == JTokenType.String)
            {
                var s = ((string)t).Trim();
                double v;
                if (s.StartsWith("$") && args != null && args.TryGetValue(s.Substring(1), out v))
                    return (float)v;
                if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v))
                    return (float)v;
                throw new ArgumentException("no value for " + s);
            }

            return t.Value<float>();
        }

        // ------------------------------------------------------------------ the shipped table
        public static JObject Default()
        {
            return JObject.Parse(@"{
  ""version"": 3,
  ""about"": ""HCDI GCS command table: operational verb -> what each vehicle type is sent. Steps: mode ($hold = the vehicle's own hold mode), cmd (MAV_CMD name + p[7], $lat $lon $alt $wp $value), wp, act (GCS action), pause, resume, if (pausedHere | airborne). orElse runs when a step is refused. Edit and save: the GCS reloads it."",
  ""verbs"": {
    ""start"":    { ""label"": ""START"", ""from"": [""Ready""], ""expect"": [""Executing""], ""hint"": ""START is for an armed vehicle on the ground"",
                  ""by"": { ""Copter"": { ""steps"": [ { ""mode"": ""AUTO"" }, { ""cmd"": ""MISSION_START"", ""p"": [0,0,0,0,0,0,0] } ] },
                          ""Plane"":  { ""steps"": [ { ""mode"": ""AUTO"" } ] },
                          ""Rover"":  { ""steps"": [ { ""mode"": ""AUTO"" } ] } } },
    ""continue"": { ""label"": ""CONTINUE"", ""from"": [""Paused"", ""Holding"", ""GoingTo"", ""Orbiting"", ""Manual""], ""expect"": [""Executing""], ""hint"": ""CONTINUE rejoins the mission from a pause, hold, GO TO or orbit"",
                  ""by"": { ""Other"": { ""steps"": [ { ""if"": ""pausedHere"", ""then"": [ { ""resume"": true } ], ""else"": [ { ""mode"": ""AUTO"" } ] } ] } } },
    ""skip"":     { ""label"": ""SKIP TO WP"", ""from"": [""Executing"", ""Paused""], ""args"": [""wp""],
                  ""by"": { ""Other"": { ""steps"": [ { ""wp"": ""$wp"" } ] } } },
    ""restart"":  { ""label"": ""RESTART"", ""from"": [""Complete"", ""Executing"", ""Paused"", ""Holding"", ""GoingTo"", ""Orbiting""], ""expect"": [""Executing""],
                  ""by"": { ""Other"": { ""steps"": [ { ""wp"": 1 }, { ""mode"": ""AUTO"" } ] } } },
    ""hold"":     { ""label"": ""HOLD"", ""from"": [""Executing"", ""GoingTo""], ""expect"": [""Paused"", ""Holding""], ""hint"": ""HOLD pauses a mission or a GO TO"",
                  ""by"": { ""Other"": { ""steps"": [ { ""pause"": true } ] } } },
    ""loiter"":   { ""label"": ""LOITER"", ""from"": [""Executing"", ""Paused"", ""Complete"", ""GoingTo"", ""Orbiting"", ""Returning"", ""Manual""], ""expect"": [""Holding""], ""hint"": ""LOITER is for an airborne vehicle that is not holding or landing already"",
                  ""by"": { ""Other"": { ""steps"": [ { ""mode"": ""$hold"" } ] } } },
    ""goto"":     { ""label"": ""GO TO"", ""from"": [""Executing"", ""Paused"", ""Complete"", ""Holding"", ""GoingTo"", ""Orbiting"", ""Manual""], ""expect"": [""GoingTo""], ""args"": [""lat"", ""lon"", ""value""],
                  ""by"": { ""Other"": { ""steps"": [ { ""act"": ""goto"" } ] } } },
    ""orbit"":    { ""label"": ""ORBIT AT"", ""from"": [""Executing"", ""Paused"", ""Complete"", ""Holding"", ""GoingTo"", ""Orbiting"", ""Manual""], ""expect"": [""Orbiting""], ""args"": [""lat"", ""lon"", ""value""],
                  ""by"": { ""Plane"": { ""steps"": [ { ""act"": ""orbit"" } ] }, ""Copter"": { ""steps"": [ { ""act"": ""orbit"" } ] } } },
    ""circle"":   { ""label"": ""CIRCLE"", ""from"": [""Executing"", ""Paused"", ""Complete"", ""Holding"", ""GoingTo"", ""Manual""], ""expect"": [""Orbiting""],
                  ""by"": { ""Copter"": { ""steps"": [ { ""mode"": ""CIRCLE"" } ] } } },
    ""alt"":      { ""label"": ""ALTITUDE"", ""from"": [""Executing"", ""Paused"", ""Holding"", ""GoingTo"", ""Orbiting"", ""Complete""], ""args"": [""value""],
                  ""by"": { ""Plane"": { ""steps"": [ { ""act"": ""alt"" } ] }, ""Copter"": { ""steps"": [ { ""act"": ""alt"" } ] } } },
    ""speed"":    { ""label"": ""SPEED"", ""from"": [""Executing"", ""Paused"", ""Holding"", ""GoingTo"", ""Orbiting"", ""Complete""], ""args"": [""value""],
                  ""by"": { ""Other"": { ""steps"": [ { ""act"": ""speed"" } ] } } },
    ""lookAt"":   { ""label"": ""LOOK AT"", ""args"": [""lat"", ""lon""],
                  ""by"": { ""Other"": { ""steps"": [ { ""act"": ""roi"" } ] } } },
    ""return"":   { ""label"": ""RETURN"", ""from"": [""Executing"", ""Paused"", ""Complete"", ""Holding"", ""GoingTo"", ""Orbiting"", ""Landing"", ""Manual""], ""expect"": [""Returning""],
                  ""by"": { ""Other"": { ""steps"": [ { ""mode"": ""RTL"" } ] } } },
    ""land"":     { ""label"": ""LAND"", ""from"": [""Executing"", ""Paused"", ""Complete"", ""Holding"", ""GoingTo"", ""Orbiting"", ""Returning"", ""Manual""], ""expect"": [""Landing""],
                  ""by"": { ""Plane"": { ""steps"": [ { ""act"": ""land"" } ] }, ""Copter"": { ""steps"": [ { ""act"": ""land"" } ] } } }
  }
}");
        }
    }
}
