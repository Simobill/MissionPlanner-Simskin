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

  // ---------------------------------------------------------------- placed ground units (Land unit set 10)
  // Echelon amplifier (SIDC digits 9-10), squad to battalion
  var ECHELONS = [['12', 'Squad', 'Sqd'], ['13', 'Section', 'Sec'], ['14', 'Platoon', 'Pl'], ['15', 'Company', 'Coy'], ['16', 'Battalion', 'Bn']];
  var EI = { '12': 0, '13': 1, '14': 2, '15': 3, '16': 4 };

  /*
   * Notional WEZ defaults per type and echelon (squad … battalion). Planning placeholders from typical organic
   * weapons; set real figures from the intelligence picture. g: ground WEZ m (max effective range of the
   * unit's own weapons). a: air WEZ [range m, max height m above the site] against a small UAV; null = none.
   */
  var UNITS = [
    { id: 'inf', n: 'Infantry', e: '121100', g: [500, 600, 800, 2000, 4000], a: [[600, 500], [600, 500], [800, 600], [1000, 700], [1500, 1000]], w: 'rifles, LMG/GPMG; ATGM and mortars at company/battalion' },
    { id: 'motinf', n: 'Motorised infantry', e: '121104', g: [600, 700, 1000, 2000, 4000], a: [[800, 600], [800, 600], [1000, 700], [1500, 1000], [1500, 1000]], w: 'as infantry, vehicle HMG' },
    { id: 'mechinf', n: 'Mechanised infantry', e: '121102', g: [2000, 2000, 2500, 4000, 4000], a: [[1500, 1000], [1500, 1000], [2000, 1500], [2000, 1500], [2000, 1500]], w: 'IFV autocannon, ATGM' },
    { id: 'armour', n: 'Armour', e: '120500', g: [3000, 3000, 3000, 3000, 3000], a: [[1500, 1000], [1500, 1000], [1500, 1000], [1500, 1000], [1500, 1000]], w: 'tank gun; HMG against air' },
    { id: 'recon', n: 'Reconnaissance', e: '121300', g: [1500, 1500, 2000, 2500, 3000], a: [[1500, 1000], [1500, 1000], [1500, 1000], [1500, 1000], [1500, 1000]], w: 'vehicle weapons' },
    { id: 'at', n: 'Anti-armour', e: '120400', g: [2500, 3000, 4000, 4000, 4000], a: [[600, 500], [600, 500], [600, 500], [800, 600], [800, 600]], w: 'ATGM; small arms against air' },
    { id: 'arty', n: 'Field artillery', e: '130300', g: [24000, 24000, 24000, 24000, 24000], a: [[400, 300], [400, 300], [400, 300], [600, 500], [600, 500]], w: '155 mm (about 24 km; 30+ km with base-bleed or assisted rounds)' },
    { id: 'mortar', n: 'Mortar', e: '130800', g: [3500, 3500, 5600, 5600, 7000], a: [[400, 300], [400, 300], [400, 300], [600, 500], [600, 500]], w: '60 / 81 / 120 mm' },
    { id: 'ad', n: 'Air defence', e: '130100', g: [1000, 1000, 1000, 1500, 1500], a: [[5000, 3500], [5000, 3500], [6000, 3500], [8000, 5000], [8000, 5000]], w: 'MANPADS teams; SHORAD at company/battalion' },
    { id: 'eng', n: 'Engineer', e: '140700', g: [400, 400, 600, 800, 1000], a: [[400, 300], [400, 300], [600, 500], [600, 500], [800, 600]], w: 'small arms' },
    { id: 'uas', n: 'UAS unit', e: '121900', g: [300, 300, 300, 400, 400], a: null, w: 'launch/control site; its aircraft reach far beyond the ring' },
    { id: 'signal', n: 'Signal', e: '111000', g: [300, 300, 300, 400, 400], a: [[400, 300], [400, 300], [400, 300], [400, 300], [400, 300]], w: 'self-defence' },
    { id: 'supply', n: 'Supply', e: '163400', g: [300, 300, 300, 400, 400], a: [[400, 300], [400, 300], [400, 300], [400, 300], [400, 300]], w: 'self-defence' },
    { id: 'transport', n: 'Transport', e: '163600', g: [300, 300, 300, 400, 400], a: [[400, 300], [400, 300], [400, 300], [400, 300], [400, 300]], w: 'self-defence' },
    { id: 'maint', n: 'Maintenance', e: '161100', g: [300, 300, 300, 400, 400], a: [[400, 300], [400, 300], [400, 300], [400, 300], [400, 300]], w: 'self-defence' },
    { id: 'medical', n: 'Medical', e: '161300', g: [100, 100, 100, 100, 100], a: null, w: 'protected: no WEZ (ring shows the site only)' }
  ];
  function unitType(id) { for (var i = 0; i < UNITS.length; i++) if (UNITS[i].id === id) return UNITS[i]; return UNITS[0]; }
  function echName(e, short) { for (var i = 0; i < ECHELONS.length; i++) if (ECHELONS[i][0] === e) return ECHELONS[i][short ? 2 : 1]; return ''; }

  /** Notional WEZ for a type and echelon: {radius (ground), airR, effCeil}. */
  function unitDefaults(utype, ech) {
    var t = unitType(utype), i = EI[ech] != null ? EI[ech] : 2, a = t.a ? t.a[i] : null;
    return { radius: t.g[i], airR: a ? a[0] : 0, effCeil: a ? a[1] : 0 };
  }
  function unitSidc(z) {
    var e = EI[z.ech] != null ? z.ech : '14';
    return '10' + '0' + (ID[z.ident] || ID.hostile) + '10' + '0' + (z.hq ? '2' : '0') + e + unitType(z.utype).e + '00' + '00';
  }
  /** A unit's air WEZ as a threat zone (hostile or suspect with an air WEZ), else null. Mirrors ZoneKind.AsAirThreat. */
  function unitAirThreat(z) {
    if (z.kind !== 'unit' || !(z.airR > 0) || (z.ident !== 'hostile' && z.ident !== 'suspect')) return null;
    return { id: z.id, kind: 'threat', shape: 'circle', name: z.name, lat: z.lat, lon: z.lon, radius: z.airR, siteH: z.siteH != null ? z.siteH : 2,
      effCeil: z.effCeil || 0, effFloor: z.effFloor || 0, los: z.los !== false, unit: true };
  }

  var api = { UNITS: UNITS, ECHELONS: ECHELONS, unitType: unitType, echName: echName, unitDefaults: unitDefaults, unitSidc: unitSidc, unitAirThreat: unitAirThreat,
    platform: platform, vehicleSidc: vehicleSidc, threatSidc: threatSidc, threatLabel: function (id) { return (THREAT[id] || THREAT.custom).label; }, ID: ID };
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
    // on screen: heading plus the map's bearing (vehicle up turns the map; the symbol itself stays level)
    var turn = window.Ops && Ops.bearing ? Ops.bearing() : 0;
    var moving = (v.gs || 0) >= 1, hdg = Math.round((((v.hdg || 0) + turn) % 360 + 360) % 360 / 5) * 5;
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

  /** Placed units are always drawn as APP-6 symbols: they have no other icon. */
  api.unitIcon = function (z, sel) {
    var sym = icon(unitSidc(z), { uniqueDesignation: z.name, size: 24, outlineColor: sel ? '#E0A832' : BASE.outlineColor, outlineWidth: sel ? 6 : BASE.outlineWidth });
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
