/*
 * Holidays, worked out for any year: for countdowns ("12 days until Christmas") and for slides that show themselves
 * around a holiday every year. Shared by the screens and the designer (window.SignageHolidays) and the server
 * (require). Plain older JavaScript. Dates are local, at midnight; a holiday lasts its whole day.
 */
(function (root) {
  'use strict';
  function nth(y, m, weekday, n) {            // the nth weekday of a month (n = -1: the last)
    if (n < 0) { var d = new Date(y, m + 1, 0); while (d.getDay() !== weekday) d.setDate(d.getDate() - 1); return d; }
    var f = new Date(y, m, 1), add = (weekday - f.getDay() + 7) % 7;
    return new Date(y, m, 1 + add + (n - 1) * 7);
  }
  function easter(y) {                         // Anonymous Gregorian algorithm (Meeus/Jones/Butcher)
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    var h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    var month = Math.floor((h + l - 7 * m + 114) / 31), day = (h + l - 7 * m + 114) % 31 + 1;
    return new Date(y, month - 1, day);
  }
  function plus(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  var LIST = [
    ['newyear', 'New Year’s Day', function (y) { return new Date(y, 0, 1); }],
    ['mlk', 'Martin Luther King Jr. Day', function (y) { return nth(y, 0, 1, 3); }],
    ['valentines', 'Valentine’s Day', function (y) { return new Date(y, 1, 14); }],
    ['presidents', 'Presidents’ Day', function (y) { return nth(y, 1, 1, 3); }],
    ['palmsunday', 'Palm Sunday', function (y) { return plus(easter(y), -7); }],
    ['goodfriday', 'Good Friday', function (y) { return plus(easter(y), -2); }],
    ['easter', 'Easter', easter],
    ['mothers', 'Mother’s Day', function (y) { return nth(y, 4, 0, 2); }],
    ['memorial', 'Memorial Day', function (y) { return nth(y, 4, 1, -1); }],
    ['pentecost', 'Pentecost', function (y) { return plus(easter(y), 49); }],
    ['fathers', 'Father’s Day', function (y) { return nth(y, 5, 0, 3); }],
    ['july4', 'Independence Day', function (y) { return new Date(y, 6, 4); }],
    ['labor', 'Labor Day', function (y) { return nth(y, 8, 1, 1); }],
    ['halloween', 'Halloween / Fall Festival', function (y) { return new Date(y, 9, 31); }],
    ['veterans', 'Veterans Day', function (y) { return new Date(y, 10, 11); }],
    ['thanksgiving', 'Thanksgiving', function (y) { return nth(y, 10, 4, 4); }],
    ['advent', 'First Sunday of Advent', function (y) { var c = new Date(y, 11, 25), s = plus(c, -((c.getDay() + 7) % 7 || 7)); return plus(s, -21); }],
    ['christmaseve', 'Christmas Eve', function (y) { return new Date(y, 11, 24); }],
    ['christmas', 'Christmas', function (y) { return new Date(y, 11, 25); }]
  ];
  var BY = {}; LIST.forEach(function (h) { BY[h[0]] = h; });
  // The holiday's next date, or today's while it's the day itself
  function next(id, now) {
    var h = BY[id]; if (!h) return null;
    now = now ? new Date(now) : new Date();
    var d = h[2](now.getFullYear());
    if (plus(d, 1) <= now) d = h[2](now.getFullYear() + 1);
    return d;
  }
  // Is it within `before` days before the holiday, the day itself, or `after` days after it?
  function inSeason(id, now, before, after) {
    now = now ? new Date(now) : new Date();
    var h = BY[id]; if (!h) return false;
    for (var y = now.getFullYear() - 1; y <= now.getFullYear() + 1; y++) {
      var d = h[2](y);
      if (now >= plus(d, -(before || 0)) && now < plus(d, 1 + (after || 0))) return true;
    }
    return false;
  }
  var api = { list: LIST.map(function (h) { return { id: h[0], name: h[1] }; }), next: next, inSeason: inSeason, easter: easter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SignageHolidays = api;
})(this);
