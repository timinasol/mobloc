import { deflateSync } from 'node:zlib';

// Gera um PNG simples (céu, sol e telhado com painéis) para a mídia de exemplo, sem depender de arquivos.
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const b of buf) {
    let c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function sampleRoofPng(w = 480, h = 320): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const sun = Math.hypot(x - w * 0.78, y - h * 0.25) < 36;
      const roof = y > h * 0.5 && y > h * 0.5 + (Math.abs(x - w / 2) * 0.35) - 40;
      const panel = roof && y > h * 0.62 && y < h * 0.92 && x > w * 0.2 && x < w * 0.8 && (x % 40 > 3) && (y % 26 > 3);
      const rgb = sun ? [255, 205, 50] : panel ? [28, 52, 110] : roof ? [150, 70, 50] : [120 + (y * 80) / h, 180 + (y * 40) / h, 235];
      raw[i] = rgb[0]!; raw[i + 1] = rgb[1]!; raw[i + 2] = rgb[2]!;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
