// Runs the reference cases of MissionPlannerTests/OpsGCS/LandingBlocksTests.cs against Web/landing.js, so the page and
// Core/LandingBlocks.cs build the same blocks.  node OpsGCS/tools/landing-check.js
'use strict';
global.window = { Ops: {} };
var LB = require('../Web/landing.js'), fails = 0;
function eq(name, exp, got, tol) {
  var ok = Array.isArray(exp) ? JSON.stringify(exp) === JSON.stringify(got) : Math.abs(exp - got) <= (tol || 1e-6);
  if (!ok) { fails++; console.log('FAIL ' + name + ': expected ' + JSON.stringify(exp) + ', got ' + JSON.stringify(got)); }
}
function d(a, b) { var R = 6371000, r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos((a.lat + b.lat) / 2 * r), y = (b.lat - a.lat) * r; return Math.sqrt(x * x + y * y) * R; }
var site = function (h) { return { lat: 38, lon: 23, hdg: h == null ? 270 : h }; }, cmds = function (b) { return b.items.map(function (x) { return x.cmd; }); };

var b = LB.build('fw', site(), {});
eq('fw cmds', [189, 31, 16, 21], cmds(b)); eq('fw R', 80, b.radiusM); eq('fw Va', 16, b.approachMs); eq('fw final', 400, b.finalM);
eq('fw finalAlt', 35, b.finalAltM); eq('fw pattern', 700, b.patternM); eq('fw patternAlt', 61, b.patternAltM); eq('fw glide', 5, b.glideDeg, .05);
eq('fw abort', 30, b.items[3].p1); eq('fw loiter r', 80, b.items[1].p2); eq('fw tangent', 1, b.items[1].p4);
eq('fw final dist', 400, d(b.items[2], b.items[3]), 2); eq('fw start dist', 700, d(b.items[0], b.items[3]), 3);

var p = LB.profileOf({ landing: { AIRSPEED_CRUISE: 22, TECS_LAND_ARSPD: 17, ROLL_LIMIT_DEG: 45, WP_LOITER_RAD: -80 } }, 'fw');
b = LB.build('fw', site(), p);
eq('20kg R', 85.45, b.radiusM, .05); eq('20kg final', 450, b.finalM); eq('20kg finalAlt', 39, b.finalAltM); eq('20kg pattern', 750, b.patternM); eq('20kg patternAlt', 65, b.patternAltM);

var s = site(); s.groundRel = 12; b = LB.build('fw', s, {});
eq('grel td', 12, b.items[3].alt); eq('grel final', 47, b.items[2].alt); eq('grel pattern', 73, b.items[1].alt);

b = LB.build('quad', site(0), {});
eq('quad cmds', [189, 16, 85], cmds(b)); eq('quad entry', 300, b.finalM); eq('quad alt', 40, b.finalAltM);
b = LB.build('quad', site(0), { cruiseMs: 25, qTransDecel: 1, qRtlAltM: 40 });
eq('quad fast entry', 600, b.finalM); eq('quad fast alt', 50, b.finalAltM);

b = LB.build('copter', site(), { precisionLand: true });
eq('copter cmds', [189, 16, 21], cmds(b)); eq('copter alt', 20, b.items[1].alt); eq('copter hold', 2, b.items[1].p1); eq('copter plnd', 1, b.items[2].p2);

['rover', 'boat'].forEach(function (af) {
  b = LB.build(af, site(90), {});
  eq(af + ' cmds', [178, 16, 16], cmds(b)); eq(af + ' slow', 1.5, b.items[0].p2); eq(af + ' gate', 30, d(b.items[1], { lat: 38, lon: 23 }), .5);
});

eq('hdg wind', 250, LB.heading(250, 6, 90)); eq('hdg calm', 90, LB.heading(250, 1, 90)); eq('hdg none', 90, LB.heading(null, null, 450));
eq('order ok', [], LB.unreachable([22, 16, 189, 31, 16, 21, 189, 31, 16, 21]));
eq('order wp', [7], LB.unreachable([22, 16, 189, 31, 16, 21, 16]));
eq('order alt', [7, 8], LB.unreachable([22, 16, 189, 31, 16, 21, 16, 21]));
eq('order rtl', [], LB.unreachable([22, 16, 20]));
console.log(fails ? fails + ' failed' : 'landing.js matches LandingBlocks (all cases)');
process.exit(fails ? 1 : 0);
