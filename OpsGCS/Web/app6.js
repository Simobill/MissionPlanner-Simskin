/* HCDI GCS: APP-6(D) symbols (switchable) and the greyscale basemap filter.
 * Symbol codes are 20-digit APP-6(D) / MIL-STD-2525D SIDCs, drawn by milsymbol (MIT, vendor/milsymbol).
 * Codes are built here from the MAVLink vehicle type and the threat preset, so the host only sends mavType.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- codes (pure; also loaded by tests)
  // SIDC: version(2) context(1) identity(1) set(2) status(1) hq/tf/dummy(1) amplifier(2) entity(6) mod1(2) mod2(2)
  var ID = { pending: '0', unknown: '1', assumed: '2', friend: '3', neutral: '4', suspect: '5', hostile: '6' };

  // MAV_TYPE groups (common.xml)
  var MT_ROTOR = [2, 3, 4, 13, 14, 15, 29, 35];   // quad, coaxial, heli, hexa, octo, tri, dodeca, deca
  var MT_VTOL = [19, 20, 21, 22, 23, 24, 25];      // VTOL tailsitter / quad / tiltrotor / reserved (QuadPlane)
  var FW_TYPE = { ArduPlane: 1, ArduCopter2: 2, ArduCopter: 2, ArduRover: 10, ArduSub: 12 };

  /** Platform for a vehicle: {set, entity, mod1, type, label}. */
  function platform(mavType, firmware) {
    var t = mavType == null || mavType === 0 ? FW_TYPE[firmware] : mavType;
    if (t === 1 || t === 16 || t === 7) return { set: '01', entity: '110300', mod1: '00', label: 'UAV (fixed wing)' };
    if (MT_VTOL.indexOf(t) >= 0) return { set: '01', entity: '110300', mod1: '08', label: 'UAV (VTOL)' };
    if (MT_ROTOR.indexOf(t) >= 0) return { set: '01', entity: '110400', mod1: '00', label: 'VT-UAV (rotary)' };
    if (t === 11) return { set: '30', entity: '120700', mod1: '00', label: 'USV' };
    if (t === 12) return { set: '35', entity: '110400', mod1: '00', label: 'UUV' };
    // APP-6(D) has no unmanned ground vehicle entity: utility vehicle, with "UGV" in the type field
    if (t === 10) return { set: '15', entity: '140100', mod1: '00', type: 'UGV', label: 'UGV (utility vehicle)' };
    return { set: '01', entity: '110300', mod1: '00', label: 'UAV' };
  }

  /**
   * Operational condition from the GCS health roll-up (APP-6(D) status digit): 2 fully capable,
   * 3 damaged. Caution and warning both show "damaged"; "destroyed" is never inferred from telemetry.
   */
  function condition(worst, connected) {
    if (connected === false) return '3';
    if (worst >= 2) return '3';
    if (worst === 1) return '2';
    return '0';
  }

  function vehicleSidc(v, identity) {
    var p = platform(v.mavType, v.firmware);
    return '10' + '0' + ID[identity || 'friend'] + p.set + condition(v.worst, v.connected) + '0' + '00' + p.entity + p.mod1 + '00';
  }

  // Threat presets (zones.js) to hostile APP-6(D) codes
  var THREAT = {
    gun: { set: '15', entity: '110500', label: 'Air defence gun' },
    manpads: { set: '15', entity: '111101', label: 'Air defence missile launcher, light' },
    shorad: { set: '15', entity: '111104', label: 'Air defence missile launcher, medium' },
    jammer: { set: '10', entity: '150500', label: 'Electronic warfare unit' },
    laser: { set: '15', entity: '201000', label: 'Laser' },
    sensor: { set: '15', entity: '220300', label: 'Radar' },
    custom: { set: '15', entity: '110000', label: 'Weapon / weapon system' }
  };
  function threatSidc(presetId, identity) {
    var t = THREAT[presetId] || THREAT.custom;
    return '10' + '0' + ID[identity || 'hostile'] + t.set + '0' + '0' + '00' + t.entity + '00' + '00';
  }

  var api = { platform: platform, vehicleSidc: vehicleSidc, threatSidc: threatSidc, threatLabel: function (id) { return (THREAT[id] || THREAT.custom).label; }, ID: ID };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.OpsApp6 = api;

  // ---------------------------------------------------------------- rendering + settings (page only)
  var Ops = root.Ops, $ = Ops.$, ms = root.ms;
  var cache = {}, cacheN = 0;
  var BASE = {
    size: 26, standard: 'APP6', colorMode: 'Light', fontfamily: 'Inter, Arial, sans-serif', infoSize: 46,
    infoColor: '#F2F4F7', infoOutlineColor: '#05080C', infoOutlineWidth: 4, outlineColor: '#05080C', outlineWidth: 3
  };

  /** Leaflet-ready symbol: {html, w, h, ax, ay}. Cached; telemetry text is rounded by the callers. */
  function icon(sidc, opts) {
    var o = {};
    for (var k in BASE) o[k] = BASE[k];
    for (var j in opts || {}) if (opts[j] != null && opts[j] !== '') o[j] = opts[j];
    var key = sidc + JSON.stringify(o);
    var hit = cache[key];
    if (hit) return hit;
    if (!ms) return null;
    var s = new ms.Symbol(sidc, o), sz = s.getSize(), an = s.getAnchor();
    if (++cacheN > 600) { cache = {}; cacheN = 0; }
    return (cache[key] = { html: s.asSVG(), w: Math.ceil(sz.width), h: Math.ceil(sz.height), ax: an.x, ay: an.y, valid: s.isValid() });
  }
  api.icon = icon;

  /**
   * Divicon for a vehicle in APP-6 mode: callsign, altitude and mode carried as text fields (speed stays in the
   * fleet card). Land and sea symbols use the standard direction stem; for air symbols milsymbol's arrow from the
   * centre is short and black, so a longer outlined heading arrow is drawn from the centre instead.
   */
  api.vehicleIcon = function (v) {
    var p = platform(v.mavType, v.firmware), air = p.set === '01';
    var moving = (v.gs || 0) >= 1, hdg = Math.round((v.hdg || 0) / 5) * 5;
    var sym = icon(vehicleSidc(v), {
      uniqueDesignation: v.name,
      altitudeDepth: v.hasPos ? Math.round(v.alt) + ' m' : '',
      additionalInformation: ((v.mode || '').toUpperCase() + (v.connected === false ? ' LOST' : '')).trim(),
      type: p.type || '',
      direction: moving && !air ? hdg : undefined,
      outlineColor: v.active ? '#E0A832' : BASE.outlineColor,
      outlineWidth: v.active ? 6 : BASE.outlineWidth
    });
    if (!sym) return null;
    var html = sym.html;
    if (air && moving) {
      var col = '#F2F4F7'; // white even when selected: the route line is amber
      html += '<svg class="a6dir" width="110" height="110" viewBox="-55 -55 110 110" style="left:' + (sym.ax - 55) + 'px;top:' + (sym.ay - 55) + 'px;transform:rotate(' + hdg + 'deg)">' +
        '<path d="M0 -16 V-50 M-6 -42 L0 -51 L6 -42" fill="none" stroke="#05080C" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="M0 -16 V-50 M-6 -42 L0 -51 L6 -42" fill="none" stroke="' + col + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    }
    return L.divIcon({ className: 'app6', iconSize: [sym.w, sym.h], iconAnchor: [sym.ax, sym.ay], html: html });
  };

  api.threatIcon = function (z) {
    var sym = icon(threatSidc(z.preset), { uniqueDesignation: z.name, size: 22 });
    if (!sym) return null;
    return L.divIcon({ className: 'app6', iconSize: [sym.w, sym.h], iconAnchor: [sym.ax, sym.ay], html: sym.html });
  };

  // settings: symbol style (gcs | app6) and greyscale basemap; both kept per workstation
  var hooks = [];
  var A = { style: Ops.store('opsgcs.symbols') === 'app6' ? 'app6' : 'gcs', grey: Ops.store('opsgcs.greyMap') === '1' };
  api.on = function () { return A.style === 'app6' && !!ms; };
  api.onChange = function (f) { hooks.push(f); };
  Ops.app6 = api;

  function apply() {
    $('symstyle').value = A.style;
    $('t-grey').classList.toggle('on', A.grey);
    $('t-grey').setAttribute('aria-pressed', A.grey);
    document.body.classList.toggle('greymap', A.grey);
    document.body.classList.toggle('sym-app6', api.on());
    hooks.forEach(function (f) { try { f(); } catch (e) { /* keep other hooks running */ } });
  }
  $('symstyle').onchange = function () { A.style = this.value; Ops.store('opsgcs.symbols', A.style); apply(); };
  $('t-grey').onclick = function () { A.grey = !A.grey; Ops.store('opsgcs.greyMap', A.grey ? '1' : '0'); apply(); };
  if (!ms) $('symstyle').querySelector('[value=app6]').disabled = true;
  apply();
})(typeof window !== 'undefined' ? window : this);
