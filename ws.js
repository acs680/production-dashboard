/*
 * A small WebSocket server (RFC 6455), so the dashboard stays free of add-on packages.
 * Enough for the intercom: text and binary messages, ping / pong, close. No extensions.
 *   upgrade(req, socket, head) -> connection | null
 *   connection: send(string | Buffer), close(), on('message', (data, isBinary)), on('close'), alive
 */
'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1 << 20;

class Conn extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.alive = true;
    this.buf = Buffer.alloc(0);
    this.frag = null;           // { opcode, parts } while a fragmented message arrives
    socket.setNoDelay(true);
    socket.on('data', d => this.onData(d));
    socket.on('close', () => this.gone());
    socket.on('error', () => this.gone());
    this.pingTimer = setInterval(() => {
      if (this.missed > 2) return this.socket.destroy();
      this.missed = (this.missed || 0) + 1;
      this.frame(0x9, Buffer.alloc(0));
    }, 15e3);
  }
  gone() {
    if (!this.alive) return;
    this.alive = false;
    clearInterval(this.pingTimer);
    this.emit('close');
  }
  frame(opcode, payload) {
    if (!this.alive) return;
    const n = payload.length;
    let head;
    if (n < 126) { head = Buffer.alloc(2); head[1] = n; }
    else if (n < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(n, 2); }
    else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    head[0] = 0x80 | opcode;
    try { this.socket.write(Buffer.concat([head, payload])); } catch { this.gone(); }
  }
  send(data) {
    if (typeof data === 'string') this.frame(0x1, Buffer.from(data));
    else this.frame(0x2, Buffer.isBuffer(data) ? data : Buffer.from(data));
  }
  // How much is waiting to go out (to skip audio for a slow phone instead of building a delay)
  get backlog() { return this.socket.writableLength; }
  close() { this.frame(0x8, Buffer.alloc(0)); setTimeout(() => this.socket.destroy(), 200); this.gone(); }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, opcode = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (len > MAX_MESSAGE) return this.socket.destroy();
      const need = off + (masked ? 4 : 0) + len;
      if (b.length < need) return;
      let payload = b.subarray(off + (masked ? 4 : 0), need);
      if (masked) {
        const mask = b.subarray(off, off + 4), out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      }
      this.buf = b.subarray(need);
      this.missed = 0;
      if (opcode === 0x8) { this.close(); return; }
      if (opcode === 0x9) { this.frame(0xA, payload); continue; }
      if (opcode === 0xA) continue;
      if (opcode === 0x0 && this.frag) {
        this.frag.parts.push(payload);
        if (fin) { const m = Buffer.concat(this.frag.parts), op = this.frag.opcode; this.frag = null; this.deliver(op, m); }
        continue;
      }
      if (!fin) { this.frag = { opcode, parts: [payload] }; continue; }
      this.deliver(opcode, payload);
    }
  }
  deliver(opcode, payload) {
    if (opcode === 0x1) this.emit('message', payload.toString('utf8'), false);
    else if (opcode === 0x2) this.emit('message', payload, true);
  }
}

function upgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') { socket.destroy(); return null; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
               `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const c = new Conn(socket);
  if (head && head.length) c.onData(head);
  return c;
}

module.exports = { upgrade };
