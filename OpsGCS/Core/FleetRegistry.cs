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
    /// fleet.json: role profiles (what a vehicle in that role is and carries: ISTAR capabilities, sensors, payloads,
    /// cargo, speeds, endurance) and bindings of live vehicles (by MAVLink system id) to roles. Meant to be edited
    /// outside the GCS too: roles are kept as written, unknown fields included, and only "bindings" is rewritten
    /// when a vehicle is assigned from the FLEET screen. Pure apart from the file read/write.
    /// </summary>
    public class FleetRegistry
    {
        public const string FileName = "fleet.json";

        public string Path { get; private set; }
        public JArray Roles { get; private set; } = new JArray();
        public List<FleetBinding> Bindings { get; private set; } = new List<FleetBinding>();
        public string LoadError { get; private set; }

        public FleetRegistry(string path)
        {
            Path = path;
        }

        /// <summary>Reads the file; writes the notional starter roles first when there is none.</summary>
        public void Load()
        {
            LoadError = null;
            try
            {
                if (!File.Exists(Path))
                {
                    Roles = StarterRoles();
                    Bindings = new List<FleetBinding>();
                    Save();
                    return;
                }

                var o = JObject.Parse(File.ReadAllText(Path));
                Roles = Clean(o["roles"] as JArray);
                Bindings = new List<FleetBinding>();
                foreach (var b in (o["bindings"] as JArray) ?? new JArray())
                {
                    var sys = b.Value<int?>("sysid");
                    var role = (string)b["role"];
                    if (sys.HasValue && sys.Value > 0 && sys.Value < 256 && !string.IsNullOrEmpty(role) && Bindings.All(x => x.SysId != sys.Value))
                        Bindings.Add(new FleetBinding { SysId = sys.Value, Role = role, Callsign = ((string)b["callsign"] ?? "").Trim(), Camera = (string)b["camera"] });
                }
            }
            catch (Exception ex)
            {
                // keep what was loaded before; say why on the FLEET screen
                LoadError = ex.Message;
            }
        }

        /// <summary>Writes roles as they are and the bindings. Null when saved, else why not.</summary>
        public string Save()
        {
            try
            {
                Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path));
                JObject o;
                try
                {
                    o = File.Exists(Path) ? JObject.Parse(File.ReadAllText(Path)) : new JObject();
                }
                catch
                {
                    o = new JObject();
                }

                if (o["about"] == null)
                    o["about"] = "HCDI GCS fleet: role profiles and which vehicle (MAVLink sysid) fills each role. Edit roles freely; " +
                                 "the FLEET screen rewrites only 'bindings'. Starter roles are notional: replace with your platforms.";
                o["roles"] = Roles;
                o["bindings"] = new JArray(Bindings.Select(b =>
                {
                    var j = new JObject { ["sysid"] = b.SysId, ["role"] = b.Role, ["callsign"] = b.Callsign ?? "" };
                    if (!string.IsNullOrEmpty(b.Camera))
                        j["camera"] = b.Camera;
                    return j;
                }));
                var tmp = Path + ".tmp";
                File.WriteAllText(tmp, o.ToString(Formatting.Indented));
                if (File.Exists(Path))
                    File.Replace(tmp, Path, null);
                else
                    File.Move(tmp, Path);
                return null;
            }
            catch (Exception ex)
            {
                return ex.Message;
            }
        }

        public JObject Role(string id)
        {
            return Roles.OfType<JObject>().FirstOrDefault(r => (string)r["id"] == id);
        }

        public FleetBinding BindingOf(int sysid)
        {
            return Bindings.FirstOrDefault(b => b.SysId == sysid);
        }

        public JObject RoleOf(int sysid)
        {
            var b = BindingOf(sysid);
            return b == null ? null : Role(b.Role);
        }

        /// <summary>Assigns a vehicle to a role (replacing its earlier one). Null when done, else why not.</summary>
        public string Bind(int sysid, string roleId, string callsign)
        {
            if (sysid <= 0 || sysid > 255)
                return "bad system id";
            if (Role(roleId) == null)
                return "no role '" + roleId + "' in " + FileName;
            Bindings.RemoveAll(b => b.SysId == sysid);
            Bindings.Add(new FleetBinding { SysId = sysid, Role = roleId, Callsign = (callsign ?? "").Trim() });
            Bindings = Bindings.OrderBy(b => b.SysId).ToList();
            return null;
        }

        public bool Unbind(int sysid)
        {
            return Bindings.RemoveAll(b => b.SysId == sysid) > 0;
        }

        /// <summary>
        /// The name a bound vehicle goes by: its binding's callsign, else the role's callsign plus a number counted
        /// among the vehicles in that role (HAWK-1, HAWK-2). Null when not bound or the role has no callsign.
        /// </summary>
        public string CallsignOf(int sysid)
        {
            var b = BindingOf(sysid);
            if (b == null)
                return null;
            if (!string.IsNullOrEmpty(b.Callsign))
                return b.Callsign;
            var role = Role(b.Role);
            var cs = role == null ? null : ((string)role["callsign"] ?? "").Trim();
            if (string.IsNullOrEmpty(cs))
                return null;
            var n = Bindings.Where(x => x.Role == b.Role).OrderBy(x => x.SysId).ToList().FindIndex(x => x.SysId == sysid) + 1;
            return cs + "-" + n;
        }

        /// <summary>The camera field of view of the role's first imaging sensor (hfovDeg), if the role gives one.</summary>
        public double? CameraFovOf(int sysid)
        {
            var role = RoleOf(sysid);
            var sensors = role == null ? null : role["sensors"] as JArray;
            if (sensors == null)
                return null;
            foreach (var s in sensors.OfType<JObject>())
            {
                var f = s.Value<double?>("hfovDeg");
                if (f.HasValue && f.Value > 0 && f.Value < 180)
                    return f.Value;
            }

            return null;
        }

        /// <summary>Name of the vehicle's survey camera: its own, else the role's surveyCamera. Null when neither is given.</summary>
        public string SurveyCameraOf(int sysid)
        {
            var b = BindingOf(sysid);
            if (b == null)
                return null;
            if (!string.IsNullOrEmpty(b.Camera))
                return b.Camera;
            var role = Role(b.Role);
            var c = role == null ? null : role["surveyCamera"];
            return c != null && c.Type == JTokenType.String && ((string)c).Length > 0 ? (string)c : null;
        }

        /// <summary>Sets a bound vehicle's survey camera; null or empty goes back to the role's. False when it has no role.</summary>
        public bool SetSurveyCamera(int sysid, string camera)
        {
            var b = BindingOf(sysid);
            if (b == null)
                return false;
            b.Camera = string.IsNullOrWhiteSpace(camera) ? null : camera.Trim();
            return true;
        }

        /// <summary>Roles without an id or name are dropped; ids are kept unique.</summary>
        private static JArray Clean(JArray roles)
        {
            var outp = new JArray();
            var seen = new HashSet<string>();
            foreach (var r in (roles ?? new JArray()).OfType<JObject>())
            {
                var id = ((string)r["id"] ?? "").Trim();
                if (id.Length == 0 || string.IsNullOrWhiteSpace((string)r["name"]) || !seen.Add(id))
                    continue;
                outp.Add(r);
            }

            return outp;
        }

        public static JArray StarterRoles()
        {
            return JArray.Parse(@"[
  { ""id"": ""isr-fw"", ""name"": ""ISR fixed wing"", ""role"": ""ISR"", ""class"": ""FW"", ""callsign"": ""HAWK"",
    ""istar"": [""EO day imagery"", ""IR night imagery"", ""Target location"", ""Wide-area search""],
    ""sensors"": [ { ""type"": ""EO/IR gimbal"", ""hfovDeg"": 60, ""zoom"": ""30x"" } ],
    ""payloads"": [""EO/IR gimbal""], ""cargo"": { ""kg"": 0 },
    ""cruiseMs"": 22, ""enduranceMin"": 120, ""linkRangeKm"": 30, ""ceilingM"": 3000, ""notes"": ""notional"" },
  { ""id"": ""relay-vtol"", ""name"": ""Relay VTOL"", ""role"": ""RELAY"", ""class"": ""VTOL"", ""callsign"": ""ECHO"",
    ""istar"": [""Communications relay"", ""EO overwatch""],
    ""sensors"": [ { ""type"": ""EO"", ""hfovDeg"": 70 } ],
    ""payloads"": [""Mesh radio relay"", ""EO camera""], ""cargo"": { ""kg"": 0 },
    ""cruiseMs"": 20, ""enduranceMin"": 90, ""linkRangeKm"": 25, ""ceilingM"": 2500, ""notes"": ""notional"" },
  { ""id"": ""close-mr"", ""name"": ""Close-look multirotor"", ""role"": ""RECCE"", ""class"": ""MR"", ""callsign"": ""WASP"",
    ""istar"": [""EO zoom"", ""Close inspection"", ""Battle damage assessment""],
    ""sensors"": [ { ""type"": ""EO zoom"", ""hfovDeg"": 55, ""zoom"": ""10x"" } ],
    ""payloads"": [""EO zoom camera""], ""cargo"": { ""kg"": 0 },
    ""cruiseMs"": 12, ""enduranceMin"": 35, ""linkRangeKm"": 8, ""ceilingM"": 1500, ""notes"": ""notional"" },
  { ""id"": ""cargo-mr"", ""name"": ""Cargo multirotor"", ""role"": ""LOGISTICS"", ""class"": ""MR"", ""callsign"": ""MULE"",
    ""istar"": [],
    ""sensors"": [ { ""type"": ""FPV"", ""hfovDeg"": 90 } ],
    ""payloads"": [""Cargo hook"", ""Winch""], ""cargo"": { ""kg"": 5, ""volumeL"": 20, ""release"": ""winch / drop"" },
    ""cruiseMs"": 10, ""enduranceMin"": 25, ""linkRangeKm"": 8, ""ceilingM"": 1000, ""notes"": ""notional"" },
  { ""id"": ""patrol-usv"", ""name"": ""Patrol USV"", ""role"": ""PATROL"", ""class"": ""BOAT"", ""callsign"": ""TRITON"",
    ""istar"": [""EO day imagery"", ""AIS picture"", ""Radar""],
    ""sensors"": [ { ""type"": ""EO/IR mast"", ""hfovDeg"": 45 } ],
    ""payloads"": [""EO/IR mast"", ""Marine radar""], ""cargo"": { ""kg"": 50 },
    ""cruiseMs"": 8, ""enduranceMin"": 600, ""linkRangeKm"": 20, ""notes"": ""notional"" },
  { ""id"": ""recce-ugv"", ""name"": ""Recce UGV"", ""role"": ""RECCE"", ""class"": ""ROVER"", ""callsign"": ""BADGER"",
    ""istar"": [""EO day imagery"", ""CBRN sensing""],
    ""sensors"": [ { ""type"": ""EO pan-tilt"", ""hfovDeg"": 65 } ],
    ""payloads"": [""Pan-tilt camera"", ""CBRN detector""], ""cargo"": { ""kg"": 30 },
    ""cruiseMs"": 3, ""enduranceMin"": 240, ""linkRangeKm"": 3, ""notes"": ""notional"" }
]");
        }
    }

    public class FleetBinding
    {
        public int SysId;
        public string Role;
        public string Callsign;
        public string Camera;      // survey camera by its name in the camera list; null: the role's "surveyCamera"
    }
}
