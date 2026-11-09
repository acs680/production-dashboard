/* Intercom audio processors (run inside the browser's audio engine).
   ic-capture: hands the microphone's samples to the page.
   ic-player: plays what the dashboard sends, with a small buffer to ride over network hiccups. */
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(ch.slice(0));
    return true;
  }
}
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(sampleRate * 2); this.r = 0; this.w = 0; this.n = 0; this.playing = false;
    this.start = Math.round(sampleRate * 0.06);   // wait for 60 ms before playing
    this.max = Math.round(sampleRate * 0.35);     // never more than 350 ms behind
    this.port.onmessage = e => {
      const d = e.data, L = this.buf.length;
      for (let i = 0; i < d.length; i++) { this.buf[this.w] = d[i]; this.w = (this.w + 1) % L; }
      this.n += d.length;
      if (this.n > this.max) { const drop = this.n - Math.round(sampleRate * 0.1); this.r = (this.r + drop) % L; this.n -= drop; }
    };
  }
  process(_, outputs) {
    const out = outputs[0][0], L = this.buf.length;
    if (!this.playing && this.n >= this.start) this.playing = true;
    for (let i = 0; i < out.length; i++) {
      if (this.playing && this.n > 0) { out[i] = this.buf[this.r]; this.r = (this.r + 1) % L; this.n--; }
      else { out[i] = 0; this.playing = false; }
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    return true;
  }
}
registerProcessor('ic-capture', Capture);
registerProcessor('ic-player', Player);
