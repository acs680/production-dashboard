/* Keyword matching, shared by the server (alerts, hidden transcript words) and the pages (alerts, highlights).
   Whole words, ignoring capital letters:
     sound     "sound", "Sound," -- not "sounds" or "soundcheck"
     sound*    words starting with sound: "sounds", "soundcheck"
     *check    words ending in check: "soundcheck", "mic check"
     *sound*   sound anywhere inside a word (the old behavior)
     stand by  the phrase, with any spacing between the words
   ES5, so it also runs on old TV browsers. */
(function (root) {
  'use strict';
  // letters (including accented ones) and digits are word characters; spaces, punctuation and apostrophes aren't,
  // so "Joel" matches in "Joel's" and "sound" in "sound."
  var WORD = /[A-Za-z0-9À-ɏͰ-ϿЀ-ӿ]/;
  var cache = {};

  function compile(keyword) {
    var raw = String(keyword == null ? '' : keyword).trim();
    if (cache.hasOwnProperty(raw)) return cache[raw];
    var startWild = raw.charAt(0) === '*', endWild = raw.length > 1 && raw.charAt(raw.length - 1) === '*';
    var core = raw.replace(/^\*+/, '').replace(/\*+$/, '').trim();
    var out = null;
    if (core) {
      var src = core.split(/\s+/).map(function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('\\s+');
      out = { text: raw, re: new RegExp(src, 'gi'), startWild: startWild, endWild: endWild };
    }
    cache[raw] = out;
    return out;
  }

  function isWord(c) { return !!c && WORD.test(c); }

  // Every match of one keyword in text: [{ start, end }], end widened to the end of the word for "sound*"
  function matchesOf(text, keyword) {
    var k = compile(keyword), out = [];
    if (!k || !text) return out;
    text = String(text);
    var re = k.re, m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      var s = m.index, e = s + m[0].length;
      if (!m[0].length) { re.lastIndex++; continue; }
      if (k.startWild) while (s > 0 && isWord(text.charAt(s - 1))) s--;
      else if (isWord(text.charAt(s - 1)) && isWord(text.charAt(s))) { re.lastIndex = m.index + 1; continue; }
      if (k.endWild) while (e < text.length && isWord(text.charAt(e))) e++;
      else if (isWord(text.charAt(e)) && isWord(text.charAt(e - 1))) { re.lastIndex = m.index + 1; continue; }
      out.push({ start: s, end: e });
      re.lastIndex = e;
    }
    return out;
  }

  function has(text, keyword) { return matchesOf(text, keyword).length > 0; }
  function hasAny(text, keywords) {
    for (var i = 0; i < (keywords || []).length; i++) if (keywords[i] && has(text, keywords[i])) return true;
    return false;
  }
  // Matches of several keywords, earliest first, without overlaps (the longer one wins at the same spot):
  // [{ start, end, index }] where index is the keyword's position in the list
  function find(text, keywords) {
    var all = [];
    (keywords || []).forEach(function (kw, i) { matchesOf(text, kw).forEach(function (m) { m.index = i; all.push(m); }); });
    all.sort(function (a, b) { return a.start - b.start || (b.end - b.start) - (a.end - a.start); });
    var out = [], until = 0;
    for (var j = 0; j < all.length; j++) if (all[j].start >= until) { out.push(all[j]); until = all[j].end; }
    return out;
  }

  var api = { compile: compile, has: has, hasAny: hasAny, find: find };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.keywordMatch = api;
})(this);
