// HCDI GCS · map overlay: EGSA87 / GGRS87 grid (EPSG:2100, the Greek Grid), switchable in MAP LAYERS.
// Lines of constant easting and northing, drawn as curves (computed point by point through the
// inverse projection, so they stay true away from the 24°E central meridian), spacing chosen from the zoom
// (100 m … 100 km), every 10th line heavier, labelled in metres on the left and bottom edges.
(function () {
  'use strict';
  var Ops = window.Ops, C = window.OpsCoords;
  if (!Ops || !C || !C.fromGreekGrid) return;
  var $ = Ops.$, map = Ops.map;

  Ops.vectorPane('gridPane');                          // lines turn with the map (vehicle up)
  map.getPane('gridPane').style.zIndex = 380;          // over tiles and zones, under routes and vehicles
  map.getPane('gridPane').style.pointerEvents = 'none';
  Ops.uprightPane('gridLabelPane');                    // labels stay level on screen
  map.getPane('gridLabelPane').style.zIndex = 390;
  map.getPane('gridLabelPane').style.pointerEvents = 'none';
  var ORANGE = '#FF8A1F';
  var lyr = L.layerGroup();
  var on = Ops.store('opsgcs.grid.egsa') === '1';
  var STEPS = [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];

  function ll(e, n) { var g = C.fromGreekGrid(e, n); return L.latLng(g.lat, g.lon); }

  function draw() {
    lyr.clearLayers();
    if (!on) return;
    var b = map.getBounds(), size = map.getSize();
    // grid extent of the view: corners and edge midpoints
    var probe = [b.getSouthWest(), b.getNorthWest(), b.getNorthEast(), b.getSouthEast(),
      L.latLng(b.getSouth(), b.getCenter().lng), L.latLng(b.getNorth(), b.getCenter().lng),
      L.latLng(b.getCenter().lat, b.getWest()), L.latLng(b.getCenter().lat, b.getEast())];
    var E = [], N = [];
    probe.forEach(function (p) { var g = C.toGreekGrid(p.lat, p.lng); E.push(g.e); N.push(g.n); });
    var e0 = Math.min.apply(null, E), e1 = Math.max.apply(null, E), n0 = Math.min.apply(null, N), n1 = Math.max.apply(null, N);
    // EPSG:2100 is meaningful over Greece and its seas; well outside it the lines mean little
    if (e1 < -200000 || e0 > 1200000 || n1 < 3500000 || n0 > 4900000) { $('grid-status').textContent = 'Outside the Greek Grid area'; return; }
    // about 90 px between lines
    var mPerPx = (e1 - e0) / Math.max(1, size.x), step = STEPS[STEPS.length - 1];
    for (var i = 0; i < STEPS.length; i++) if (STEPS[i] / mPerPx >= 90) { step = STEPS[i]; break; }
    $('grid-status').textContent = 'EPSG:2100 · lines every ' + (step >= 1000 ? step / 1000 + ' km' : step + ' m');
    var major = step * 10, samples = 24;
    var opt = function (isMajor) { return { pane: 'gridPane', color: ORANGE, weight: isMajor ? 1.6 : .8, opacity: isMajor ? .85 : .5, interactive: false }; };
    var pad = step;
    var lines = 0;
    for (var e = Math.ceil((e0 - pad) / step) * step; e <= e1 + pad && lines < 80; e += step, lines++) {
      var pts = [];
      for (var k = 0; k <= samples; k++) pts.push(ll(e, n0 - pad + (n1 - n0 + 2 * pad) * k / samples));
      L.polyline(pts, opt(e % major === 0)).addTo(lyr);
      label(pts, e, 'e');
    }
    lines = 0;
    for (var n = Math.ceil((n0 - pad) / step) * step; n <= n1 + pad && lines < 80; n += step, lines++) {
      var pts2 = [];
      for (var k2 = 0; k2 <= samples; k2++) pts2.push(ll(e0 - pad + (e1 - e0 + 2 * pad) * k2 / samples, n));
      L.polyline(pts2, opt(n % major === 0)).addTo(lyr);
      label(pts2, n, 'n');
    }
  }

  /** Label where the line meets the top edge (eastings; the bottom has the legend and mode bar) or the left edge (northings). */
  function label(pts, v, kind) {
    var size = map.getSize(), best = null;
    for (var i = 1; i < pts.length; i++) {
      var a = map.latLngToContainerPoint(pts[i - 1]), b = map.latLngToContainerPoint(pts[i]);
      var edge = kind === 'e' ? 14 : 64;
      var av = kind === 'e' ? a.y : a.x, bv = kind === 'e' ? b.y : b.x;
      if ((av - edge) * (bv - edge) <= 0 && av !== bv) {
        var f = (edge - av) / (bv - av);
        best = L.point(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f);
        break;
      }
    }
    if (!best) return;
    if (kind === 'e' && (best.x < 230 || best.x > size.x - 40)) return;   // clear of the zoom buttons and MAP LAYERS
    if (kind === 'n' && (best.y < 36 || best.y > size.y - 70)) return;
    var txt = (kind === 'e' ? 'E ' : 'N ') + Math.round(v).toLocaleString('en-US').replace(/,/g, ' ');
    L.marker(map.containerPointToLatLng(best), {
      pane: 'gridLabelPane', interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'gridlbl ' + kind, html: '<span>' + txt + '</span>', iconSize: [0, 0] })
    }).addTo(lyr);
  }

  function render() {
    $('t-grid').classList.toggle('on', on);
    $('t-grid').setAttribute('aria-pressed', on);
    if (on) { if (!map.hasLayer(lyr)) lyr.addTo(map); draw(); }
    else { map.removeLayer(lyr); $('grid-status').textContent = 'Greek Grid, labels in metres'; }
  }
  $('t-grid').onclick = function () { on = !on; Ops.store('opsgcs.grid.egsa', on ? '1' : '0'); render(); };
  var t = null;
  map.on('moveend zoomend resize rotate', function () { if (!on) return; clearTimeout(t); t = setTimeout(draw, 60); });
  render();
})();
