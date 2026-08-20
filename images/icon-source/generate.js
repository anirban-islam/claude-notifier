/**
 * Generates images/icon.png with no dependencies — a Marketplace icon must be a real PNG (SVG is
 * rejected at publish time), so this writes the chunks by hand and lets zlib do the compression.
 *
 *   node images/icon-source/generate.js
 *
 * Excluded from the VSIX via .vscodeignore. Replace images/icon.png with anything you like; only the
 * "at least 128x128, not an SVG" rule matters.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
/** Each pixel is averaged over an NxN grid of samples, which is what keeps the curves smooth. */
const SAMPLES = 4;

const INK = [0xd9, 0x77, 0x57]; // Claude coral, and the galleryBanner's companion colour.
const TOP = [0x2a, 0x23, 0x1d]; // Warm dark, matching galleryBanner.color (#1f1b17) in the middle.
const BOTTOM = [0x15, 0x11, 0x0e];
const CORNER = 52 / SIZE;

/** Squared distance helper for the circular pieces of the bell. */
function inCircle(u, v, cu, cv, r) {
  const du = u - cu;
  const dv = v - cv;
  return du * du + dv * dv <= r * r;
}

/**
 * A bell in normalised coordinates, where u and v run from -1 to 1 with the origin at the centre.
 * The body is a power curve rather than an ellipse: an exponent below 1 flares the sides outward
 * towards the base, which is what reads as a bell instead of an egg.
 */
function inBell(u, v) {
  const au = Math.abs(u);

  if (inCircle(u, v, 0, -0.86, 0.075)) {
    return true; // handle
  }
  if (inCircle(u, v, 0, 0.68, 0.13)) {
    return true; // clapper
  }
  if (v >= 0.44 && v <= 0.57) {
    const overhang = 0.72;
    // Rounded ends on the base bar.
    if (au <= overhang - 0.06) {
      return true;
    }
    return inCircle(au, v, overhang - 0.06, 0.505, 0.065);
  }
  if (v >= -0.75 && v < 0.44) {
    const t = (v + 0.75) / 1.19;
    return au <= 0.1 + 0.52 * Math.pow(t, 0.75);
  }
  if (v < -0.75) {
    return inCircle(u, v, 0, -0.75, 0.1); // domed top
  }
  return false;
}

/** Rounded-square mask, in the same normalised space. */
function inPlate(u, v) {
  const r = CORNER * 2;
  const au = Math.abs(u);
  const av = Math.abs(v);
  if (au > 1 || av > 1) {
    return false;
  }
  if (au <= 1 - r || av <= 1 - r) {
    return true;
  }
  return inCircle(au, av, 1 - r, 1 - r, r);
}

function build() {
  // RGBA, one filter byte per row (filter 0 = none).
  const stride = SIZE * 4 + 1;
  const raw = Buffer.alloc(stride * SIZE);

  for (let y = 0; y < SIZE; y += 1) {
    raw[y * stride] = 0;

    for (let x = 0; x < SIZE; x += 1) {
      let plate = 0;
      let bell = 0;

      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const u = ((x + (sx + 0.5) / SAMPLES) / SIZE) * 2 - 1;
          const v = ((y + (sy + 0.5) / SAMPLES) / SIZE) * 2 - 1;
          if (inPlate(u, v)) {
            plate += 1;
            if (inBell(u, v)) {
              bell += 1;
            }
          }
        }
      }

      const total = SAMPLES * SAMPLES;
      const alpha = plate / total;
      const glyph = bell / total;

      // Vertical gradient for the plate, then the glyph composited over it.
      const mix = y / (SIZE - 1);
      const offset = y * stride + 1 + x * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const background = TOP[channel] + (BOTTOM[channel] - TOP[channel]) * mix;
        raw[offset + channel] = Math.round(background * (1 - glyph) + INK[channel] * glyph);
      }
      raw[offset + 3] = Math.round(alpha * 255);
    }
  }

  return raw;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // colour type: RGBA
ihdr[10] = 0; // deflate
ihdr[11] = 0; // adaptive filtering
ihdr[12] = 0; // no interlace

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(build(), { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);

const target = path.join(__dirname, '..', 'icon.png');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, png);
console.log(`Wrote ${target} (${SIZE}x${SIZE}, ${png.length} bytes)`);
