using System;
using System.Collections.Concurrent;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using GMap.NET;
using GMap.NET.MapProviders;
using log4net;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.WebUI
{
    /// <summary>
    /// Hosts the operator web UI (opsgcs-web/index.html) in WebView2 over the Flight Data view.
    /// Pages are served from a virtual host mapped to the install folder; map tiles are served from
    /// Mission Planner's own GMap provider and cache through a second virtual host.
    /// Messages: page -> host as JSON objects with "type"; host -> page "state" snapshots.
    /// </summary>
    public class OpsWebHost
    {
        private static readonly ILog log = LogManager.GetLogger(MethodBase.GetCurrentMethod().DeclaringType);

        public const string PageHost = "opsgcs.local";
        public const string TileHost = "tiles.opsgcs.local";

        /// <summary>
        /// One per start of the program, in the page's address: the page opens every tab on its default screen when it
        /// sees a new one, and keeps its state when only the page reloads (a WebView2 restart in flight).
        /// </summary>
        public static readonly string Session = Guid.NewGuid().ToString("N");

        private readonly Control _parent;
        private readonly Func<GMapProvider> _provider;
        private WebView2 _view;
        private bool _ready;
        private Panel _cover;
        private Label _coverText;
        private bool _pageReady;
        private bool _wantShown;
        private System.Windows.Forms.Timer _readyFallback;
        private bool _coverShown = true, _viewShown;   // own flags: Control.Visible reads false while the parent screen is hidden

        /// <summary>The page's own ground colour (app.css --ground), so nothing light ever shows.</summary>
        public static readonly Color Ground = Color.FromArgb(0x10, 0x16, 0x1F);

        /// <summary>Longest wait for the page's first message before showing it anyway (a script error must not hide the GCS).</summary>
        private const int PageReadyFallbackMs = 10000;

        /// <summary>Raised on the UI thread for every message from the page.</summary>
        public event Action<JObject> MessageReceived;

        /// <summary>Raised on the UI thread once, with null on success or the failure reason.</summary>
        public event Action<string> Initialized;

        private readonly bool _visualHosting;

        /// <summary>WebView2's documented switch for hosting mode; read once, when the environment is created.</summary>
        public const string HostingModeVariable = "COREWEBVIEW2_FORCED_HOSTING_MODE";
        public const string WindowToVisual = "COREWEBVIEW2_HOSTING_MODE_WINDOW_TO_VISUAL";

        public OpsWebHost(Control parent, Func<GMapProvider> provider, bool visualHosting = true)
        {
            _parent = parent;
            _provider = provider;
            _visualHosting = visualHosting;
        }

        /// <summary>
        /// Picks the hosting mode before the WebView2 environment exists. A value already set outside the
        /// process (for example by a technician testing) is left alone.
        /// </summary>
        private void ApplyHostingMode()
        {
            var preset = Environment.GetEnvironmentVariable(HostingModeVariable);
            if (!string.IsNullOrEmpty(preset))
            {
                log.Info("OpsGCS web: hosting mode preset outside OpsGCS: " + preset);
                return;
            }

            if (_visualHosting)
                Environment.SetEnvironmentVariable(HostingModeVariable, WindowToVisual);
            log.Info("OpsGCS web: hosting mode " + (_visualHosting ? "window-to-visual" : "windowed"));
        }

        public bool Ready
        {
            get { return _ready; }
        }

        public Control View
        {
            get { return _view; }
        }

        public static string WebFolder
        {
            get { return Path.Combine(MissionPlanner.Utilities.Settings.GetRunningDirectory(), "opsgcs-web"); }
        }

        public async void Start()
        {
            try
            {
                if (!File.Exists(Path.Combine(WebFolder, "index.html")))
                {
                    Fail("opsgcs-web/index.html missing from the install folder");
                    return;
                }

                // an opaque backstop over Mission Planner's own Flight Data from the first paint: while WebView2 starts,
                // and on every return to FLY before the web content is composited, this shows instead of the stock screen
                _cover = new Panel { Dock = DockStyle.Fill, BackColor = Ground };
                _coverText = new Label
                {
                    Dock = DockStyle.Fill,
                    TextAlign = ContentAlignment.MiddleCenter,
                    ForeColor = Color.FromArgb(0x8A, 0x96, 0xA6),
                    BackColor = Ground,
                    Font = new Font("Segoe UI", 11f),
                    Text = "Starting operator display\u2026"
                };
                _cover.Controls.Add(_coverText);
                _parent.Controls.Add(_cover);
                _cover.BringToFront();
                _wantShown = true;

                _view = new WebView2 { Dock = DockStyle.Fill, Visible = false };
                // the page's ground colour until its first paint: no white frame between navigation and render
                _view.DefaultBackgroundColor = Ground;
                _parent.Controls.Add(_view);
                _view.BringToFront();

                var dataDir = Path.Combine(MissionPlanner.Utilities.Settings.GetUserDataDirectory(), "opsgcs-webview2");
                ApplyHostingMode();
                var env = await CoreWebView2Environment.CreateAsync(null, dataDir, null);
                await _view.EnsureCoreWebView2Async(env);

                var core = _view.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreDevToolsEnabled = true; // F12 for diagnostics on test benches
                core.SetVirtualHostNameToFolderMapping(PageHost, WebFolder, CoreWebView2HostResourceAccessKind.Deny);
                core.AddWebResourceRequestedFilter("https://" + TileHost + "/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += OnWebResourceRequested;
                core.WebMessageReceived += OnWebMessage;
                core.NavigationStarting += (s, e) =>
                {
                    // the page never navigates away; keep external links out of the GCS window
                    if (!e.Uri.StartsWith("https://" + PageHost + "/", StringComparison.OrdinalIgnoreCase))
                        e.Cancel = true;
                };
                core.NewWindowRequested += (s, e) => e.Handled = true;
                core.NavigationCompleted += (s, e) =>
                {
                    if (!e.IsSuccess)
                        log.Warn("OpsGCS web: page load failed: " + e.WebErrorStatus);
                };
                core.Navigate("https://" + PageHost + "/index.html?s=" + Session);
                _readyFallback = new System.Windows.Forms.Timer { Interval = PageReadyFallbackMs };
                _readyFallback.Tick += (s, e) =>
                {
                    if (!_pageReady)
                        log.Warn("OpsGCS web: no message from the page within " + PageReadyFallbackMs / 1000 + " s; showing it anyway");
                    PageReady();
                };
                _readyFallback.Start();

                _ready = true;
                if (Initialized != null)
                    Initialized(null);
            }
            catch (Exception ex)
            {
                log.Error("OpsGCS web UI", ex);
                Fail(ex is WebView2RuntimeNotFoundException
                    ? "WebView2 runtime not installed"
                    : ex.GetType().Name + ": " + ex.Message);
            }
        }

        private void Fail(string why)
        {
            _ready = false;
            if (_readyFallback != null)
                _readyFallback.Stop();
            if (_view != null)
                _view.Visible = false;
            if (_cover != null)
                _cover.Visible = false;
            _viewShown = _coverShown = false;
            if (Initialized != null)
                Initialized(why);
        }

        /// <summary>
        /// The page's first message ("hello", sent once its script has run): from here the view can be shown
        /// without a blank frame. Until then the cover stands in for it.
        /// </summary>
        private void PageReady()
        {
            if (_readyFallback != null)
            {
                _readyFallback.Stop();
                _readyFallback.Dispose();
                _readyFallback = null;
            }

            if (_pageReady)
                return;
            _pageReady = true;
            if (_coverText != null)
                _coverText.Visible = false;   // later the cover only shows for a frame on a switch: plain ground
            Apply();
        }

        /// <summary>
        /// Web UI wanted (true) or Mission Planner's own Flight Data (false). The cover stays behind a shown view as
        /// an opaque backstop, so returning to FLY paints the page's ground colour, never the stock screen.
        /// </summary>
        public void Show(bool visible)
        {
            if (_view == null || !_ready)
                return;
            _wantShown = visible;
            Apply();
        }

        private void Apply()
        {
            if (_view == null)
                return;
            var viewOn = _ready && _wantShown && _pageReady;
            var coverOn = _ready && _wantShown;
            // z-order on a change only: view over cover over Mission Planner's own controls
            if (_cover != null && _coverShown != coverOn)
            {
                _coverShown = coverOn;
                _cover.Visible = coverOn;
                if (coverOn)
                {
                    _cover.BringToFront();
                    if (_viewShown)
                        _view.BringToFront();
                }
            }

            if (_viewShown != viewOn)
            {
                _viewShown = viewOn;
                _view.Visible = viewOn;
                if (viewOn)
                    _view.BringToFront();
            }
        }

        public bool Visible
        {
            get { return _view != null && _ready && _pageReady && _wantShown; }
        }

        /// <summary>UI thread only.</summary>
        public void Post(JObject message)
        {
            if (!_ready || _view == null || _view.CoreWebView2 == null)
                return;
            try
            {
                _view.CoreWebView2.PostWebMessageAsJson(message.ToString(Newtonsoft.Json.Formatting.None));
            }
            catch (Exception ex)
            {
                log.Debug("OpsGCS web post", ex);
            }
        }

        private void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                var msg = JObject.Parse(e.WebMessageAsJson);
                if (!_pageReady && (string)msg["type"] == "hello")
                    PageReady();
                if (MessageReceived != null)
                    MessageReceived(msg);
            }
            catch (Exception ex)
            {
                log.Warn("OpsGCS web message", ex);
            }
        }

        // ------------------------------------------------------------------ map tiles

        private void OnWebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            int z, x, y;
            string src;
            if (!TileUrl.TryParse(e.Request.Uri, TileHost, out src, out z, out x, out y) || !Basemaps.IsKnown(src))
            {
                e.Response = _view.CoreWebView2.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
                return;
            }

            var deferral = e.GetDeferral();
            Task<byte[]> fetch;
            if (src == Basemaps.Offline)
                fetch = Task.Run(() =>
                {
                    var d = TileStore.Instance.GetOffline(z, x, y);
                    if (d == null && z <= 2)
                        ReportTile(src, string.IsNullOrEmpty(TileStore.Instance.Folder) ? "no map tiles folder set (PREFERENCES)" : "no tiles here in the offline source");
                    return d;
                });
            else
            {
                var provider = Basemaps.Resolve(src, _provider != null ? _provider() : null);
                fetch = FetchTileAsync(provider, src, z, x, y).ContinueWith(t =>
                {
                    var d = t.Status == TaskStatus.RanToCompletion ? t.Result : null;
                    if (d != null)
                        TileStore.Instance.SaveCached(src, z, x, y, d);       // keep a copy in the tiles folder
                    else
                        d = TileStore.Instance.GetCached(src, z, x, y);       // server down: the copy, if any
                    return d;
                });
            }

            fetch.ContinueWith(t =>
            {
                var data = t.Status == TaskStatus.RanToCompletion ? t.Result : null;
                _parent.BeginInvoke((Action)(() =>
                {
                    try
                    {
                        var env = _view.CoreWebView2.Environment;
                        e.Response = data != null
                            ? env.CreateWebResourceResponse(new MemoryStream(data), 200, "OK",
                                "Content-Type: " + TileUrl.SniffImageType(data) + "\r\nCache-Control: max-age=86400")
                            : env.CreateWebResourceResponse(null, 404, "Not Found", "Cache-Control: no-store");
                    }
                    catch (Exception ex)
                    {
                        log.Debug("OpsGCS tile response", ex);
                    }
                    finally
                    {
                        deferral.Complete();
                    }
                }));
            });
        }

        private const int TileTimeoutMs = 12000;
        private const int TilesInFlightPerSource = 6;

        // per basemap, so a slow server never holds up another basemap
        private static readonly ConcurrentDictionary<string, SemaphoreSlim> TileSlots = new ConcurrentDictionary<string, SemaphoreSlim>();
        private static readonly ConcurrentDictionary<int, Task> ProviderInit = new ConcurrentDictionary<int, Task>();
        private readonly ConcurrentDictionary<string, TileHealth> _tileHealth = new ConcurrentDictionary<string, TileHealth>();

        private class TileHealth
        {
            public int Ok, Failed;
            public long LastReportTicks;
            public bool Failing;
        }

        /// <summary>
        /// GMap providers such as Bing and Google fetch their tile version or session key in OnInitialized,
        /// which Mission Planner only runs for the provider shown on its own map. Run it once, off the UI thread.
        /// </summary>
        private static Task EnsureInitialized(GMapProvider p)
        {
            if (p.IsInitialized)
                return Task.FromResult(0);
            return ProviderInit.GetOrAdd(p.DbId, _ => Task.Run(() =>
            {
                try
                {
                    // IsInitialized has an internal setter; our dictionary makes this once per provider, and
                    // the providers that do work here (Bing, Google) guard against a second call themselves
                    p.OnInitialized();
                }
                catch (Exception ex)
                {
                    log.Info("OpsGCS tile provider init " + p.Name + ": " + ex.Message);
                }
            }));
        }

        /// <summary>
        /// At most a few fetches per basemap at a time, so blocking provider calls cannot starve the thread
        /// pool, and a hard timeout so a slow server fails visibly instead of leaving the map blank.
        /// </summary>
        private async Task<byte[]> FetchTileAsync(GMapProvider provider, string src, int z, int x, int y)
        {
            if (provider == null)
                return null;
            await EnsureInitialized(provider).ConfigureAwait(false);
            var slots = TileSlots.GetOrAdd(src, _ => new SemaphoreSlim(TilesInFlightPerSource));
            if (!await slots.WaitAsync(TileTimeoutMs).ConfigureAwait(false))
            {
                ReportTile(src, "server too slow: tiles queued for more than 12 s");
                return null;
            }

            var work = Task.Run(() =>
            {
                try
                {
                    Exception err;
                    var img = GMaps.Instance.GetImageFrom(provider, new GPoint(x, y), z, out err);
                    if (img != null && img.Data != null)
                        return Tuple.Create(img.Data.ToArray(), (string)null);
                    return Tuple.Create((byte[])null, err != null ? (err.InnerException ?? err).Message : "no tile returned");
                }
                catch (Exception ex)
                {
                    return Tuple.Create((byte[])null, (ex.InnerException ?? ex).Message);
                }
                finally
                {
                    slots.Release(); // only when the fetch really ends
                }
            });

            var done = await Task.WhenAny(work, Task.Delay(TileTimeoutMs)).ConfigureAwait(false);
            var r = done == work ? work.Result : Tuple.Create((byte[])null, "no answer within 12 s");
            ReportTile(src, r.Item2);
            return r.Item1;
        }

        /// <summary>Tells the page when a basemap starts or stops failing (at most every 10 s per basemap).</summary>
        private void ReportTile(string src, string error)
        {
            var h = _tileHealth.GetOrAdd(src, _ => new TileHealth());
            JObject msg = null;
            lock (h)
            {
                var now = DateTime.UtcNow.Ticks;
                if (error == null)
                {
                    h.Ok++;
                    if (h.Failing)
                    {
                        h.Failing = false;
                        msg = new JObject { ["type"] = "tileStatus", ["src"] = src, ["ok"] = true };
                    }
                }
                else
                {
                    h.Failed++;
                    if (!h.Failing || now - h.LastReportTicks > TimeSpan.TicksPerSecond * 10)
                    {
                        h.Failing = true;
                        h.LastReportTicks = now;
                        msg = new JObject
                        {
                            ["type"] = "tileStatus", ["src"] = src, ["ok"] = false, ["error"] = error,
                            ["failed"] = h.Failed, ["loaded"] = h.Ok
                        };
                        log.Info("OpsGCS tiles " + src + ": " + error);
                    }
                }
            }

            if (msg != null)
                _parent.BeginInvoke((Action)(() => Post(msg)));
        }
    }
}
