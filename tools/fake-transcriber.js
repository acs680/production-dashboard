#!/usr/bin/env node
// Stand-in for bin/transcriber when testing on a computer without Apple's speech engine
// (COMMS_ENGINE=fake). Reads the same 16 kHz PCM on stdin and "hears" a fixed script:
// a word every 0.4 s of audio as live words, then the corrected sentence.
'use strict';
const args = process.argv.slice(2);
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
if (args.includes('--check')) { out({ t: 'check', analyzer: true, legacy: true, legacyOnDevice: true, auth: 'authorized', os: 'test', locale: 'en-US' }); process.exit(0); }
const script = (process.env.FAKE_TRANSCRIPT || 'pastor john is running about five minutes long|cue the haze for the next song|dang it the click is off|camera two hold on the keys').split('|');
const words = args.includes('--words') ? args[args.indexOf('--words') + 1] : '';
let bytes = 0, seg = 0, said = 0;
out({ t: 'ready', engine: 'fake', words });
process.stdin.on('data', d => {
  // like a real engine, silence isn't speech
  let peak = 0; for (let i = 0; i + 1 < d.length; i += 2) peak = Math.max(peak, Math.abs(d.readInt16LE(i)));
  if (peak < 300) return;
  bytes += d.length;
  const due = Math.floor(bytes / (16000 * 2 * 0.4));     // one word per 0.4 s of audio
  while (said < due) {
    said++;
    const sentence = script[seg % script.length].split(' ');
    const n = said;
    if (n < sentence.length) out({ t: 'partial', seg, text: sentence.slice(0, n).join(' ') });
    else { out({ t: 'final', seg, text: sentence.join(' ').replace(/^./, c => c.toUpperCase()) + '.' }); seg++; said = 0; bytes = 0; break; }
  }
});
process.stdin.on('end', () => process.exit(0));
