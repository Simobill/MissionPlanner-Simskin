using System;
using System.Collections.Generic;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Windows.Forms;
using MissionPlanner.GCSViews;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.OpsGCS.Services;
using MissionPlanner.OpsGCS.UI;
using MissionPlanner.OpsGCS.WebUI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>Operator web UI: state out to the page, requests in from it.</summary>
    public partial class OpsGcsPlugin
    {
        private OpsWebHost _web;
        private string _vsStatus = "Off";
        private JObject _vsJson;          // last viewshed overlay (sent once per version, again on hello)
        private bool _vsDirty;
        private int _vsVer;
        private JObject _missionJson;
        private long _missionPrint = long.MinValue;
        private int _missionVer;
        private int _wxVer;
        private WeatherSnapshot _wxSent;
        private string _webScreen;

        private void SetupWeb(FlightData fd)
        {
            if (!_cfg.WebUi)
                return;

            TilesInit();
            _web = new OpsWebHost(fd, () => fd.gMapControl1.MapProvider, _cfg.WebVisualHosting);
            _web.MessageReceived += OnWebMessage;
            _web.Initialized += why =>
            {
                if (why != null)
                {
                    log.Warn("OpsGCS web UI unavailable: " + why);
                    _alerts.Add("GCS", HealthLevel.Caution, "Web UI unavailable (" + why + "); using Layout v2");
                    // the native UI comes back: the web host has already dropped its cover
                    SetNativeTopBar(true);
                    _healthStrip.Visible = true;
                    _missionStrip.Visible = true;
                    return;
                }

                ApplyWebMode();
            };
            // FLY is the first screen: from the first paint show the web host's cover (Start adds it at once) without
            // Mission Planner's top bar and our native strips, instead of the stock screen while WebView2 starts
            _healthStrip.Visible = false;
            _missionStrip.Visible = false;
            SetNativeTopBar(false);
            _web.Start();
            MissionPlanner.Controls.MainSwitcher.Tracking += OnScreenSwitching;
            // Mission Planner themes a screen just before adding it: skin it in the same step, so CONFIG and the
            // others do not paint once in the stock theme and again in ours (the flash on every switch)
            MissionPlanner.Controls.MainSwitcher.ApplyTheme += OnScreenTheme;
        }

        /// <summary>
        /// Engineer asked for Mission Planner's own Flight Data screen (NATIVE button); cleared by the
        /// OPS tab's "HCDI FLY" button and whenever the role drops back to Operator.
        /// </summary>
        private bool _nativeFly;

        /// <summary>
        /// Web UI on the Flight Data screen for both roles (engineer panels appear when unlocked);
        /// Mission Planner's own UI on the other screens, or when an engineer chose NATIVE.
        /// </summary>
        private void ApplyWebMode()
        {
            ApplyWebMode(OpsSkin.CurrentScreen());
        }

        /// <summary>
        /// The web view and the native strips are children of Flight Data, so they hide with it; only the native top
        /// bar depends on the screen. Keeping the web view shown while another screen is up means coming back to FLY
        /// paints the web page at once, not Mission Planner's own Flight Data first (the flicker seen after SIM
        /// connects and switches to Flight Data).
        /// </summary>
        private void ApplyWebMode(string screen)
        {
            if (_web == null || !_web.Ready)
                return;

            if (_role != OpsRole.Engineer)
                _nativeFly = false;
            var onFly = screen == "FlightData";
            if (_opsPanel != null)
                _opsPanel.SetWebButton(onFly && _nativeFly);

            _web.Show(!_nativeFly);
            // assignment, not a compare: Visible reads false while Flight Data itself is hidden
            _healthStrip.Visible = _nativeFly;
            _missionStrip.Visible = _nativeFly;
            // the page has its own top bar on FLY; PLAN and engineer screens keep the native one
            SetNativeTopBar(!onFly || _nativeFly);
            _webScreen = screen;
        }

        /// <summary>
        /// MainSwitcher raises Tracking for the next screen before it adds and paints it: set the top bar and web
        /// view for that screen then, instead of on the next state tick (up to 250 ms of the wrong UI).
        /// </summary>
        private void OnScreenTheme(System.Windows.Forms.Control ctl)
        {
            try
            {
                if (ctl != null && !(ctl is FlightData))
                    OpsSkin.ApplyTree(ctl);
            }
            catch (Exception ex)
            {
                log.Debug("OpsGCS screen theme", ex);
            }
        }

        private void OnScreenSwitching(string page, string title)
        {
            try
            {
                var main = MainV2.instance;
                if (main == null || main.InvokeRequired)
                    return;
                ApplyWebMode(title);
            }
            catch (Exception ex)
            {
                log.Debug("OpsGCS screen switch", ex);
            }
        }

        private bool _nativeBarHidden;
        private bool _panelWasVisible;
        private bool _menuBtnWasVisible;

        /// <summary>
        /// Shows or hides Mission Planner's top bar. The menu strip sits inside MainV2.panel1 (and, with
        /// auto-hide, behind the "menu" button), so hiding only the strip left the panel as dead space.
        /// The panel's and button's previous visibility is restored, keeping upstream auto-hide working.
        /// </summary>
        private void SetNativeTopBar(bool show)
        {
            var main = MainV2.instance;
            if (main == null)
                return;
            var panel = main.panel1;
            var menuBtn = main.Controls.Find("menu", false).FirstOrDefault();
            main.MainMenu.Visible = true;

            if (!show)
            {
                if (_nativeBarHidden)
                {
                    // Mission Planner may show it again while it loads (menu settings): keep it hidden
                    if (OwnVisible(panel) || OwnVisible(menuBtn))
                    {
                        if (panel != null)
                            panel.Visible = false;
                        if (menuBtn != null)
                            menuBtn.Visible = false;
                        main.PerformLayout();
                    }

                    return;
                }

                // own flags: at startup the window is not shown yet, so Visible would read false for both
                _panelWasVisible = OwnVisible(panel);
                _menuBtnWasVisible = OwnVisible(menuBtn);
                if (panel != null)
                    panel.Visible = false;
                if (menuBtn != null)
                    menuBtn.Visible = false;
                _nativeBarHidden = true;
            }
            else if (_nativeBarHidden)
            {
                if (panel != null)
                    panel.Visible = _panelWasVisible;
                if (menuBtn != null)
                    menuBtn.Visible = _menuBtnWasVisible;
                _nativeBarHidden = false;
            }

            main.PerformLayout();
        }

        private static readonly MethodInfo GetStateMethod =
            typeof(Control).GetMethod("GetState", BindingFlags.NonPublic | BindingFlags.Instance, null, new[] { typeof(int) }, null);

        /// <summary>
        /// The control's own Visible flag (WinForms STATE_VISIBLE). Control.Visible also reads false while any parent
        /// is hidden, which is the case for the whole window before it is first shown.
        /// </summary>
        private static bool OwnVisible(Control c)
        {
            if (c == null)
                return false;
            try
            {
                if (GetStateMethod != null)
                    return (bool)GetStateMethod.Invoke(c, new object[] { 0x2 });
            }
            catch
            {
                // fall back to the public flag
            }

            return c.Visible;
        }

        // ------------------------------------------------------------------ state out (built on the plugin thread)

        private JObject BuildWebState(List<FleetRow> rows, FleetRow activeRow)
        {
            var inv = CultureInfo.InvariantCulture;
            var st = new JObject
            {
                ["type"] = "state",
                ["product"] = string.IsNullOrWhiteSpace(_cfg.Unit) ? _cfg.ProductName : _cfg.ProductName + " · " + _cfg.Unit,
                ["role"] = _role == OpsRole.Engineer ? "ENGINEER" : "OPERATOR",
                ["planDefaults"] = PlanDefaults()
            };
            AddSimState(st);

            var vehicles = new JArray();
            foreach (var r in rows)
            {
                var vj = VehicleJson(r);
                AddFleetFields(vj, (int)r.Mav.sysid);
                HoldTick(r, vj);
                StateTick(r, vj);
                vj["distTrav"] = Math.Round(Travelled(r));
                ZoneJson(r, vj);
                TerrainJson(r, vj);
                DetailJson(r, vj);
                vehicles.Add(vj);
            }
            st["vehicles"] = vehicles;
            st["links"] = LinksJson(rows);

            var port = activeRow != null ? activeRow.Port : MainV2.comPort;
            st["commands"] = new JArray(CommandsFor(port).Select(c => new JObject
            {
                ["label"] = c.Label,
                ["mode"] = c.Mode,
                ["caution"] = c.Caution
            }));

            var modes = new JArray();
            if (activeRow != null)
            {
                try
                {
                    foreach (var m in MissionPlanner.ArduPilot.Common.getModesList(activeRow.Mav.cs.firmware))
                        modes.Add(m.Value);
                }
                catch
                {
                    // unknown firmware: no mode list
                }
            }

            st["modes"] = modes;

            st["alerts"] = new JArray(_alerts.Snapshot().Take(40).Select(a => new JObject
            {
                ["t"] = a.TimeUtc.ToString("HH:mm:ss", inv) + "Z",
                ["veh"] = a.Vehicle,
                ["level"] = (int)a.Level,
                ["text"] = a.Text
            }));

            st["layers"] = new JObject
            {
                // the camera source draws through CameraObserve, not the radio service: either counts as on
                ["viewshed"] = _viewshed.Enabled,
                ["camera"] = _camOn,
                ["source"] = _viewshed.Source.ToString(),
                ["weather"] = _weather.Enabled,
                ["vsStatus"] = _vsStatus
            };

            var wx = WeatherJson(activeRow != null ? activeRow.Snapshot : null);
            if (wx != null)
                st["weather"] = wx;

            LiveJson(st, activeRow);

            var mission = MissionJson(activeRow);
            if (mission != null)
                st["mission"] = mission;

            return st;
        }

        private JObject VehicleJson(FleetRow r)
        {
            var s = r.Snapshot ?? new VehicleSnapshot();
            var hums = HumsTelemetry.Build(s, r.Health);
            var health = new JArray();
            foreach (var h in r.Health ?? new List<HealthItem>())
            {
                var o = new JObject { ["key"] = h.Key, ["level"] = (int)h.Level, ["value"] = h.Value, ["detail"] = h.Detail };
                // the top strip carries the detail too, so one vehicle can be flown with the left panel folded
                if (h.Key == "BATT" && s.Connected && s.BatteryVoltage > 0)
                    o["extra"] = s.BatteryVoltage.ToString("0.0", CultureInfo.InvariantCulture) + " V · " +
                                 s.BatteryCurrentA.ToString("0.0", CultureInfo.InvariantCulture) + " A";
                if (h.Key == "GPS" && s.Connected)
                    o["extra"] = s.Satellites + " sats · HDOP " + s.Hdop.ToString("0.0", CultureInfo.InvariantCulture);
                if (h.Key == "VIBE" && s.Connected)
                    o["extra"] = string.Format(CultureInfo.InvariantCulture, "X {0:0} Y {1:0} Z {2:0}", s.VibeX, s.VibeY, s.VibeZ);
                health.Add(o);
            }

            var v = new JObject
            {
                ["key"] = r.Mav.sysid + ":" + r.Mav.compid,
                ["name"] = r.Name,
                ["link"] = LinkName(r.Port),
                ["sysid"] = r.Mav.sysid,
                ["firmware"] = r.Mav.cs.firmware.ToString(),
                ["mavType"] = (int)r.Mav.aptype, // MAV_TYPE from the heartbeat; the page builds APP-6 codes from it
                ["connected"] = s.Connected,
                ["active"] = r.Active,
                ["mode"] = s.Mode ?? "",
                ["armed"] = s.Armed,
                ["vclass"] = FlightActions.Classify(r.Mav.cs.firmware.ToString()).ToString(),
                ["inAir"] = FlightActions.LooksAirborne(s.Armed, s.AltM, s.GroundSpeedMs, FlightActions.Classify(r.Mav.cs.firmware.ToString())),
                ["failsafe"] = s.Failsafe,
                ["hasPos"] = s.HasPosition,
                ["lat"] = s.Lat,
                ["lon"] = s.Lon,
                ["alt"] = Math.Round(s.AltM, 1),
                ["altAmsl"] = Math.Round(s.AltAmsl, 1),
                ["gs"] = Math.Round(s.GroundSpeedMs, 2),
                ["as"] = Math.Round(s.AirspeedMs, 2),
                ["vs"] = Math.Round(s.ClimbMs, 2),
                ["hdg"] = Math.Round(s.Heading, 1),
                ["cog"] = Math.Round(r.Mav.cs.groundcourse, 1),
                ["navBrg"] = Math.Round(r.Mav.cs.nav_bearing, 1),
                ["tgtBrg"] = Math.Round(r.Mav.cs.target_bearing, 1), // with wpDist: where the autopilot is going (loiter / guided centre)
                ["roll"] = Math.Round(s.Roll, 1),
                ["pitch"] = Math.Round(s.Pitch, 1),
                ["battPct"] = s.BatteryRemainingPct,
                ["battV"] = Math.Round(s.BatteryVoltage, 2),
                ["linkPct"] = s.LinkQualityPct,
                ["wp"] = s.CurrentWp,
                ["wpCount"] = s.MissionCount,
                ["wpDist"] = Math.Round(s.WpDistM),
                ["distHome"] = Math.Round(s.DistToHomeM),
                ["timeInAir"] = Math.Round(s.TimeInAirSec),
                ["windFrom"] = Math.Round(s.WindFromDeg),
                ["windMs"] = Math.Round(s.WindMs, 1),
                ["terrain"] = TerrainParams(r),
                ["settings"] = FlightSettings(r),
                ["landing"] = LandingParams(r),
                ["fence"] = FenceParams(r),
                ["cam"] = CameraDefaults(r),
                ["health"] = health,
                ["hums"] = HumsJson(hums),
                ["worst"] = (int)HealthEvaluator.Worst(r.Health ?? new List<HealthItem>())
            };
            v["home"] = s.HasHome ? new JObject { ["lat"] = s.HomeLat, ["lon"] = s.HomeLon, ["alt"] = Math.Round(s.HomeAltAmsl, 1) } : null;
            return v;
        }

        private static JObject HumsJson(HumsTelemetryReport report)
        {
            Func<IEnumerable<HealthItem>, JArray> items = source => new JArray((source ?? Enumerable.Empty<HealthItem>()).Select(h =>
                new JObject { ["key"] = h.Key, ["level"] = (int)h.Level, ["value"] = h.Value, ["detail"] = h.Detail }));
            return new JObject
            {
                ["available"] = report.Available,
                ["batteryUsedMah"] = report.BatteryUsedMah.HasValue ? (JToken)new JValue(Math.Round(report.BatteryUsedMah.Value)) : JValue.CreateNull(),
                ["vibrationClips"] = new JArray(report.VibrationClips.Select(n => new JValue(n))),
                ["signals"] = items(report.Signals),
                ["findings"] = items(report.Findings)
            };
        }

        private class TravelLog
        {
            public double Lat = double.NaN, Lon, Metres;
            public bool Armed;
        }

        private readonly Dictionary<string, TravelLog> _travel = new Dictionary<string, TravelLog>();

        /// <summary>
        /// Ground distance flown this sortie, metres: counts from arming, kept after disarming until the next arm.
        /// Points closer than 3 m to the last counted one are skipped, so GPS wander while hovering or parked adds
        /// nothing (a tight curve is cut by at most that much).
        /// </summary>
        private double Travelled(FleetRow r)
        {
            var key = r.Mav.sysid + ":" + r.Mav.compid;
            var s = r.Snapshot;
            TravelLog t;
            if (!_travel.TryGetValue(key, out t))
                _travel[key] = t = new TravelLog();
            if (s == null || !s.Connected)
                return t.Metres;
            if (s.Armed && !t.Armed)
            {
                t.Metres = 0; // new sortie
                t.Lat = double.NaN;
            }

            t.Armed = s.Armed;
            if (!s.Armed || !s.HasPosition)
                return t.Metres;
            if (double.IsNaN(t.Lat))
            {
                t.Lat = s.Lat;
                t.Lon = s.Lon;
                return t.Metres;
            }

            var d = Viewshed.DistanceM(t.Lat, t.Lon, s.Lat, s.Lon);
            if (d >= 3 && d < 5000) // a jump of kilometres is a GPS glitch or a relink, not flight
            {
                t.Metres += d;
                t.Lat = s.Lat;
                t.Lon = s.Lon;
            }
            else if (d >= 5000)
            {
                t.Lat = s.Lat;
                t.Lon = s.Lon;
            }

            return t.Metres;
        }

        private JObject WeatherJson(VehicleSnapshot veh)
        {
            if (!_weather.Enabled)
                return null;
            var snap = _weather.Latest;
            if (snap == null)
                return null;

            if (!ReferenceEquals(snap, _wxSent))
            {
                _wxSent = snap;
                _wxVer++;
            }

            string alert;
            var lines = WeatherCard.Lines(snap, veh, _cfg.Weather, out alert);
            var err = string.Join(" · ", new[] { snap.ModelError, snap.MetarError }.Where(e => !string.IsNullOrEmpty(e)));
            return new JObject
            {
                ["ver"] = _wxVer,
                ["fetched"] = snap.FetchedUtc.ToString("o", CultureInfo.InvariantCulture),
                ["staleMin"] = _cfg.Weather.StaleMin,
                ["centerLat"] = Math.Round(snap.CenterLat, 5),
                ["centerLon"] = Math.Round(snap.CenterLon, 5),
                ["pinned"] = snap.Pinned,
                ["cellLat"] = snap.GridCellDegLat,
                ["cellLon"] = snap.GridCellDegLon,
                ["grid"] = new JArray((snap.Grid ?? new List<WeatherPoint>()).Select(p => new JObject
                {
                    ["lat"] = p.Lat,
                    ["lon"] = p.Lon,
                    ["windDir"] = p.WindDirDeg,
                    ["windKt"] = p.WindKt,
                    ["precip"] = p.PrecipMm ?? 0
                })),
                ["lines"] = new JArray(lines.Select(l => new JArray(l.Key, l.Value))),
                ["alert"] = alert,
                ["errors"] = err.Length > 0 ? err : null
            };
        }

        /// <summary>Route, legs and terrain profile of the active vehicle's mission; rebuilt only when it changes.</summary>
        private JObject MissionJson(FleetRow active)
        {
            if (active == null || active.Mav == null || active.Mav.wps == null)
                return null;

            var items = new List<MissionItem>();
            foreach (var kv in active.Mav.wps.ToArray())
            {
                var w = kv.Value;
                items.Add(new MissionItem { Seq = w.seq, Command = w.command, Frame = w.frame, Lat = w.x / 1e7, Lon = w.y / 1e7, Z = w.z });
            }

            if (items.Count == 0)
                return null;

            var home = items.FirstOrDefault(i => i.Seq == 0);
            var homeAmsl = home != null && Math.Abs(home.Z) > 0.01 ? home.Z : active.Snapshot.HomeAltAmsl;
            var print = MissionProfile.Fingerprint(items, homeAmsl) ^ ((long)active.Mav.sysid << 48);
            if (print == _missionPrint && _missionJson != null)
                return _missionJson;

            var prof = MissionProfile.Build(items, homeAmsl, (la, lo) =>
            {
                var a = srtm.getAltitude(la, lo);
                if (a == null) return null;
                if (a.currenttype == srtm.tiletype.valid) return a.alt;
                if (a.currenttype == srtm.tiletype.ocean) return 0;
                return null;
            });

            _missionPrint = print;
            _missionVer++;
            _missionJson = new JObject
            {
                ["ver"] = _missionVer,
                ["minClearance"] = _cfg.PlanMinClearanceM,
                ["items"] = new JArray(prof.NavItems.Select(i => new JObject
                {
                    ["seq"] = i.Seq, ["lat"] = i.Lat, ["lon"] = i.Lon, ["alt"] = i.Z, ["nav"] = true
                })),
                ["legs"] = new JArray(prof.Legs.Select(l => new JObject
                {
                    ["to"] = l.To, ["len"] = Math.Round(l.Len, 1), ["checked"] = l.Checked,
                    ["minClear"] = l.MinClear == double.MaxValue ? (JToken)null : Math.Round(l.MinClear, 1)
                })),
                ["profile"] = new JArray(prof.Profile.Select(p => new JObject
                {
                    ["d"] = Math.Round(p.D, 1), ["amsl"] = Math.Round(p.Amsl, 1), ["terrain"] = Math.Round(p.Terrain, 1)
                })),
                ["wpMarks"] = new JArray(prof.WpMarks.Skip(1).Select(p => new JObject
                {
                    ["d"] = Math.Round(p.D, 1), ["amsl"] = Math.Round(p.Amsl, 1)
                }))
            };
            return _missionJson;
        }

        // ------------------------------------------------------------------ viewshed overlay (UI thread)

        private void WebViewshedFrame(ViewshedFrame frame)
        {
            if (_web == null || frame.Image == null || frame.Result == null)
                return;
            try
            {
                string b64;
                using (var ms = new MemoryStream())
                {
                    frame.Image.Save(ms, ImageFormat.Png);
                    b64 = Convert.ToBase64String(ms.ToArray());
                }

                var r = frame.Result;
                _vsVer++;
                _vsJson = new JObject
                {
                    ["ver"] = _vsVer,
                    ["png"] = b64,
                    ["bounds"] = new JObject { ["n"] = r.North, ["s"] = r.South, ["e"] = r.East, ["w"] = r.West }
                };
                _vsDirty = true;
            }
            catch (Exception ex)
            {
                log.Debug("OpsGCS viewshed encode", ex);
            }
        }

        private void WebViewshedCleared()
        {
            if (_vsJson == null || _vsJson["png"] == null)
                return;
            _vsVer++;
            _vsJson = new JObject { ["ver"] = _vsVer };
            _vsDirty = true;
        }

        // ------------------------------------------------------------------ post (UI thread)

        private void PostWebState(JObject st)
        {
            if (_web == null || !_web.Visible || st == null)
                return;

            st["link"] = LinkJson();
            if (_vsDirty && _vsJson != null)
            {
                st["viewshed"] = _vsJson;
                _vsDirty = false;
            }

            if (MainV2.instance.EnableADSB)
                st["traffic"] = TrafficJson();

            if (_routesDirty && _routesJson != null)
            {
                st["routes"] = _routesJson;
                _routesDirty = false;
            }

            if (_camDirty && _camJson != null)
            {
                st["camView"] = _camJson;
                _camDirty = false;
            }

            _web.Post(st);
        }

        private static JObject LinkJson()
        {
            var cc = MainV2._connectionControl;
            var ports = new JArray();
            var bauds = new JArray();
            string port = "", baud = "";
            if (cc != null)
            {
                foreach (var p in cc.CMB_serialport.Items)
                    ports.Add(p.ToString());
                foreach (var n in System.IO.Ports.SerialPort.GetPortNames())
                    if (!ports.Any(t => (string)t == n))
                        ports.Add(n);
                foreach (var b in cc.CMB_baudrate.Items)
                    bauds.Add(b.ToString());
                port = cc.CMB_serialport.Text;
                baud = cc.CMB_baudrate.Text;
            }

            bool connected = false;
            try
            {
                connected = MainV2.comPort.BaseStream != null && MainV2.comPort.BaseStream.IsOpen;
            }
            catch
            {
                // stream being replaced
            }

            return new JObject { ["connected"] = connected, ["port"] = port, ["baud"] = baud, ["ports"] = ports, ["bauds"] = bauds };
        }

        // ------------------------------------------------------------------ requests in (UI thread)

        private void OnWebMessage(JObject m)
        {
            var type = (string)m["type"];
            switch (type)
            {
                case "hello":
                    // page (re)loaded: resend the overlay it no longer has
                    if (_vsJson != null)
                        _vsDirty = true;
                    _routesOn = false;   // a fresh page starts with the button off
                    break;

                case "routes":
                    _routesOn = m.Value<bool?>("on") == true;
                    _routesSig = null;
                    _routesNext = DateTime.MinValue;
                    break;

                case "select":
                    SelectByKey((string)m["key"]);
                    break;

                case "setMode":
                    WebSetMode((string)m["key"], (string)m["mode"]);
                    break;

                case "connect":
                    WebConnect((string)m["port"], (string)m["baud"]);
                    break;

                case "nav":
                    if ((string)m["screen"] == "PLAN")
                    {
                        SetNativeTopBar(true);
                        MainV2.View.ShowScreen("FlightPlanner");   // the native item is hidden
                    }

                    break;

                case "layers":
                    WebLayers(m);
                    break;

                case "weatherRefresh":
                    if (m.Value<bool?>("follow") == true)
                        _weather.Pin(null);
                    else if (m["lat"] != null && m["lon"] != null)
                    {
                        var la = m.Value<double>("lat");
                        var lo = m.Value<double>("lon");
                        if (Math.Abs(la) <= 90 && Math.Abs(lo) <= 180 && (Math.Abs(la) > 0.01 || Math.Abs(lo) > 0.01))
                            _weather.Pin(new GeoPoint(la, lo));
                    }
                    else
                        _weather.RefreshNow();
                    break;

                case "engineer":
                    RequestEngineer((string)m["for"]);   // a padlock: PIN in the web dialog, then carry on
                    break;

                case "pinTry":
                    PinTry(m);
                    break;

                case "engScreen":
                    WebEngineerScreen((string)m["screen"]);
                    break;

                default:
                    if (!HandleFlyUxMessage(type, m) && !HandleActionMessage(type, m) && !HandleSimMessage(type, m) && !HandleLinkMessage(type, m) && !HandleMissionMessage(type, m) && !HandleZoneMessage(type, m) && !HandlePrefsMessage(type, m) && !HandleParamsMessage(type, m) && !HandleFleetMessage(type, m) && !HandleHoldMessage(type, m) && !HandleTilesMessage(type, m) && !HandleVerbMessage(type, m) && !HandleMultiMessage(type, m))
                        HandlePlanMessage(type, m);
                    break;
            }
        }

        private FleetRow FindRow(string key)
        {
            if (string.IsNullOrEmpty(key))
                return null;
            return BuildRows().FirstOrDefault(r => r.Mav.sysid + ":" + r.Mav.compid == key);
        }

        private void SelectByKey(string key)
        {
            var row = FindRow(key);
            if (row != null)
                SelectVehicle(row);
        }

        private void WebSetMode(string key, string mode)
        {
            if (string.IsNullOrWhiteSpace(mode))
                return;
            var row = FindRow(key);
            if (row == null || row.Snapshot == null || !row.Snapshot.Connected)
            {
                _alerts.Add("GCS", HealthLevel.Caution, "Command not sent: vehicle " + key + " not connected");
                return;
            }

            // the page confirmed with a hold; the command goes only to the vehicle it named
            SendMode(row.Port, row.Mav, row.Name, mode);
        }

        /// <summary>Present orbit radius and return altitude in metres (ACTIONS shows them), null until parameters load.</summary>
        /// <summary>
        /// The parameters that decide how a vehicle comes down, for PLAN's landing checks and FLY's LAND / RETURN
        /// explanations: RTL_AUTOLAND (plane RTL ends on the mission's landing approach), Q_ENABLE, Q_RTL_MODE (QuadPlane
        /// RTL lands vertically), Q_RTL_ALT (where LOITER to QLAND changes to hover), WP_LOITER_RAD, LAND_SPEED (copter).
        /// Raw values; null when the parameters are not loaded.
        /// </summary>
        /// <summary>
        /// What the landing checks and the landing blocks (Core/LandingBlocks, Web/landing.js) read: also cruise and
        /// approach speed, bank limit, QuadPlane transition, precision landing, the mission-end behaviour of a rover/boat.
        /// </summary>
        internal static readonly string[] LandingParamNames =
        {
            "RTL_AUTOLAND", "Q_ENABLE", "Q_RTL_MODE", "Q_RTL_ALT", "WP_LOITER_RAD", "RTL_RADIUS", "LAND_SPEED", "Q_LAND_SPEED", "LAND_FLARE_ALT",
            "AIRSPEED_CRUISE", "TRIM_ARSPD_CM", "TECS_LAND_ARSPD", "AIRSPEED_MIN", "ARSPD_FBW_MIN", "ROLL_LIMIT_DEG", "LIM_ROLL_CD",
            "LAND_ABORT_THR", "Q_OPTIONS", "Q_TRANS_DECEL", "WPNAV_SPEED", "PLND_ENABLED", "MIS_DONE_BEHAVE", "WP_SPEED"
        };

        private JObject LandingParams(FleetRow r)
        {
            try
            {
                var p = r.Mav.param;
                if (p == null || p.Count == 0)
                    return null;
                var o = new JObject();
                foreach (var n in LandingParamNames)
                    if (p.ContainsKey(n))
                        o[n] = Math.Round(p[n].Value, 2);
                // an ORBIT in progress borrows the loiter radius: plan with the vehicle's own
                double own;
                if (o["WP_LOITER_RAD"] != null && _orbitRadOrig.TryGetValue(r.Mav.sysid + ":" + r.Mav.compid, out own))
                    o["WP_LOITER_RAD"] = Math.Round(own, 2);
                o["vtol"] = FlightActions.IsVtol((int)r.Mav.aptype);
                // the mission on the vehicle (as last read or written here): its landing approach and touchdown
                var w = r.Mav.wps != null ? r.Mav.wps.Values.OrderBy(x => x.seq).ToList() : new List<MAVLink.mavlink_mission_item_int_t>();
                var ls = w.FindIndex(x => x.command == (ushort)MAVLink.MAV_CMD.DO_LAND_START);
                o["landStart"] = ls >= 0 ? (JToken)w[ls].seq : null;
                var td = w.FindIndex(Math.Max(0, ls), x => x.command == (ushort)MAVLink.MAV_CMD.LAND || x.command == (ushort)MAVLink.MAV_CMD.VTOL_LAND);
                if (td >= 0 && (w[td].x != 0 || w[td].y != 0))
                {
                    o["touchdown"] = new JObject { ["lat"] = w[td].x / 1e7, ["lon"] = w[td].y / 1e7, ["seq"] = w[td].seq };
                    var path = new JArray();
                    for (var i = Math.Max(0, ls); i <= td; i++)
                        if (w[i].x != 0 || w[i].y != 0)
                            path.Add(new JArray(w[i].x / 1e7, w[i].y / 1e7));
                    o["approach"] = path;
                }
                return o;
            }
            catch
            {
                return null;
            }
        }

        /// <summary>
        /// The zone fence switched on in the vehicle itself, whatever PLAN shows: it outlives a restart of the GCS and of
        /// the simulator. Null when there is none (or the parameters are not loaded).
        /// </summary>
        private static JObject FenceParams(FleetRow r)
        {
            var on = ParamOrNull(r, "FENCE_ENABLE");
            if (!on.HasValue || on.Value < 1)
                return null;
            return new JObject { ["type"] = ParamOrNull(r, "FENCE_TYPE"), ["total"] = ParamOrNull(r, "FENCE_TOTAL") };
        }

        /// <summary>
        /// What CAM draws this vehicle's camera with: the field of view of its FLEET role, else PREFERENCES · CAMERA, and
        /// the pitch assumed without gimbal feedback. The survey's "Gimbal camera" starts from the same figures.
        /// </summary>
        private JObject CameraDefaults(FleetRow r)
        {
            var role = Fleet().CameraFovOf((int)r.Mav.sysid);
            return new JObject
            {
                ["fov"] = Math.Round(role ?? _cfg.Camera.FovDeg, 1), ["pitch"] = CameraView.DefaultPitchDeg,
                ["from"] = role.HasValue ? "FLEET role" : "PREFERENCES", ["mount"] = ParamOrNull(r, "MNT1_TYPE", "MNT_TYPE")
            };
        }

        // ------------------------------------------------------------------ the missions of every vehicle (MSN, map tools)

        private bool _routesOn, _routesDirty;
        private int _routesVer;
        private string _routesSig;
        private DateTime _routesNext = DateTime.MinValue;
        private JObject _routesJson;

        /// <summary>
        /// While MSN is on: the route each vehicle holds, as last read or written here, posted when one of them changes.
        /// A vehicle that reports a mission nobody has read yet is marked unread.
        /// </summary>
        private void RoutesObserve(List<FleetRow> rows)
        {
            if (!_routesOn || DateTime.UtcNow < _routesNext)
                return;
            _routesNext = DateTime.UtcNow.AddSeconds(1);
            var sig = new System.Text.StringBuilder();
            var list = new JArray();
            foreach (var r in rows)
            {
                if (r.Snapshot == null || r.Mav.wps == null)
                    continue;
                var items = r.Mav.wps.ToArray().Select(kv => kv.Value).OrderBy(w => w.seq)
                    .Select(w => new MissionItem { Seq = w.seq, Command = w.command, Frame = w.frame, Lat = w.x / 1e7, Lon = w.y / 1e7, Z = w.z }).ToList();
                var unread = items.Count == 0 && r.Snapshot.Connected && r.Snapshot.MissionCount > 1;
                sig.Append(RowKey(r)).Append(r.Name).Append('=').Append(MissionProfile.Fingerprint(items, 0)).Append(unread).Append('|');
                var pts = new JArray();
                var end = false;
                foreach (var i in items)
                {
                    // up to the landing: alternate landing blocks after it are not part of the route
                    if (end || !MissionProfile.IsNav(i) || (Math.Abs(i.Lat) < 1e-7 && Math.Abs(i.Lon) < 1e-7))
                        continue;
                    pts.Add(new JArray(Math.Round(i.Lat, 6), Math.Round(i.Lon, 6)));
                    end = i.Command == LandingBlocks.NavLand || i.Command == LandingBlocks.VtolLand;
                }

                list.Add(new JObject { ["key"] = RowKey(r), ["name"] = r.Name, ["n"] = Math.Max(0, items.Count - 1), ["unread"] = unread, ["pts"] = pts });
            }

            var s = sig.ToString();
            if (s == _routesSig)
                return;
            _routesSig = s;
            _routesJson = new JObject { ["ver"] = ++_routesVer, ["list"] = list };
            _routesDirty = true;
        }

        private static JObject FlightSettings(FleetRow r)
        {
            try
            {
                var p = r.Mav.param;
                if (p == null || p.Count == 0)
                    return null;
                var cls = FlightActions.Classify(r.Mav.cs.firmware.ToString());
                var fw = r.Mav.cs.firmware.ToString();
                var o = new JObject();
                foreach (var act in new[] { FlightActions.OrbitRadius, FlightActions.RtlAlt })
                {
                    var name = FlightActions.SettingParams(act, cls).FirstOrDefault(n => p.ContainsKey(n));
                    if (name == null)
                        continue;
                    var units = ParameterMetaDataRepository.GetParameterMetaData(name, ParameterMetaDataConstants.Units, fw);
                    var per = FlightActions.ToParamUnits(1, units, name);   // parameter units per metre
                    o[act] = Math.Round(Math.Abs(p[name].Value) / (per == 0 ? 1 : per), 1);
                    o[act + "Param"] = name;
                }

                return o.Count > 0 ? o : null;
            }
            catch
            {
                return null;
            }
        }

        /// <summary>Terrain-following parameters the PLAN checks look at (null until the parameters load).</summary>
        private static JObject TerrainParams(FleetRow r)
        {
            try
            {
                var p = r.Mav.param;
                if (p == null || p.Count == 0)
                    return null;
                var o = new JObject();
                foreach (var n in new[] { "TERRAIN_ENABLE", "TERRAIN_FOLLOW", "RTL_ALTITUDE", "ALT_HOLD_RTL", "RTL_ALT_TYPE", "RTL_ALT", "TECS_CLMB_MAX", "AIRSPEED_CRUISE", "TRIM_ARSPD_CM", "WPNAV_SPEED_UP", "WPNAV_SPEED" })
                    if (p.ContainsKey(n))
                        o[n] = p[n].Value;
                return o.Count > 0 ? o : null;
            }
            catch
            {
                return null;
            }
        }

        /// <summary>Engineer screens from the web top bar: SETUP, CONFIG, SIM open Mission Planner's own views.</summary>
        /// <summary>
        /// An engineer screen from the top bar. In operator mode the buttons stay visible: a click asks for the PIN
        /// first and opens the screen once it is accepted.
        /// </summary>
        private void WebEngineerScreen(string screen)
        {
            if (_role != OpsRole.Engineer)
            {
                // the PIN dialog on the page; once accepted EngineerThen opens the screen
                RequestEngineer(screen);
                return;
            }

            if (screen == "SIM" || screen == "PREFS")
            {
                _web.Post(new JObject { ["type"] = "engOpen", ["screen"] = screen });
                return;
            }

            var main = MainV2.instance;
            System.Windows.Forms.ToolStripItem item = null;
            switch (screen)
            {
                case "CONFIG": item = main.MenuConfigTune; break;
            }

            if (item == null)
                return;
            SetNativeTopBar(true);
            item.PerformClick();
        }

        private void WebConnect(string port, string baud)
        {
            try
            {
                var cc = MainV2._connectionControl;
                var open = MainV2.comPort.BaseStream != null && MainV2.comPort.BaseStream.IsOpen;
                if (!open && cc != null)
                {
                    if (!string.IsNullOrWhiteSpace(port))
                        cc.CMB_serialport.Text = port;
                    if (!string.IsNullOrWhiteSpace(baud))
                        cc.CMB_baudrate.Text = baud;
                }

                // same path as the CONNECT button: handles connect and disconnect, prompts included
                var click = typeof(MainV2).GetMethod("MenuConnect_Click", BindingFlags.NonPublic | BindingFlags.Instance);
                if (click != null)
                    click.Invoke(MainV2.instance, new object[] { null, EventArgs.Empty });
            }
            catch (Exception ex)
            {
                log.Error("OpsGCS web connect", ex);
                _alerts.Add("GCS", HealthLevel.Warning, "Connect failed: " + (ex.InnerException ?? ex).Message);
            }
        }

        private void WebLayers(JObject m)
        {
            // CAM (map tools) turns the camera field of view on or off; it overrides the viewshed while on (15 Dec).
            // The MAP LAYERS viewshed is the GCS radio coverage only.
            // the FLY selection: CAM draws one footprint per selected vehicle (the focused one when fewer than two)
            var ck = m["camKeys"] as JArray;
            if (ck != null)
            {
                _camKeys = new HashSet<string>(ck.Select(x => (string)x).Where(x => !string.IsNullOrEmpty(x)));
                _camNext = DateTime.MinValue;
            }

            if (m["camera"] != null)
            {
                _camOn = (bool)m["camera"];
                _camAuto = _camOn;
                _camNext = DateTime.MinValue;
                if (_camOn)
                {
                    Settings.Instance[SetViewshed] = false.ToString();
                    _viewshed.Enabled = false;
                    _mapLayers.ClearViewshed();
                    WebViewshedCleared();
                    _vsStatus = "Off: the camera view (CAM) is on";
                }
                else
                {
                    CameraClearOverlay();
                    _vsStatus = _viewshed.Enabled ? _vsStatus : "Off";
                }
            }

            if (m["viewshed"] != null)
            {
                var on = (bool)m["viewshed"];
                _viewshed.Source = ViewshedSource.Radio;
                Settings.Instance[SetViewshedSource] = ViewshedSource.Radio.ToString();
                if (on && _camOn)
                {
                    on = false;
                    _vsStatus = "Camera view (CAM) is on and overrides it: turn CAM off first";
                }

                Settings.Instance[SetViewshed] = on.ToString();
                _viewshed.Enabled = on;
                if (!on)
                {
                    _mapLayers.ClearViewshed();
                    if (!_camOn)
                        _vsStatus = "Off";
                    WebViewshedCleared();
                }
                else
                {
                    _vsStatus = "Computing…";
                }
            }

            if (m["weather"] != null)
            {
                var on = (bool)m["weather"];
                Settings.Instance[SetWeather] = on.ToString();
                _weather.Enabled = on;
                if (!on)
                    _mapLayers.ClearWeather();
            }

            _layersPanel.SetState(_viewshed.Enabled, _viewshed.Source, _weather.Enabled);
        }
    }
}
