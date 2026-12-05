import * as zlib from "node:zlib";
import * as fs from "node:fs";

// --- 1. MINIMAL PNG ENCODER & CRC32 ---

const WIDTH = 1024;
const HEIGHT = 1024;
const BYTES_PER_PIXEL = 4;
const ROW_SIZE = 1 + WIDTH * BYTES_PER_PIXEL; // filter byte (0) + RGBA row

const pixelBuffer = new Uint8Array(WIDTH * HEIGHT * BYTES_PER_PIXEL);
// Fill with paper background (RGB 245, 242, 235, A 255)
for (let i = 0; i < pixelBuffer.length; i += 4) {
  pixelBuffer[i] = 245;
  pixelBuffer[i + 1] = 242;
  pixelBuffer[i + 2] = 235;
  pixelBuffer[i + 3] = 255;
}

// CRC32 table
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c;
}

function updateCrc(crc: number, buf: Uint8Array): number {
  let c = ~crc;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return ~c;
}

function crc(buf: Uint8Array): number {
  return updateCrc(0, buf);
}

function writeUint32BE(arr: Uint8Array, offset: number, val: number) {
  arr[offset] = (val >>> 24) & 0xff;
  arr[offset + 1] = (val >>> 16) & 0xff;
  arr[offset + 2] = (val >>> 8) & 0xff;
  arr[offset + 3] = val & 0xff;
}

function createChunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const chunk = new Uint8Array(12 + len);
  writeUint32BE(chunk, 0, len);
  // type
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);

  const typeAndData = chunk.subarray(4, 8 + len);
  const cVal = crc(typeAndData);
  writeUint32BE(chunk, 8 + len, cVal);
  return chunk;
}

function encodePNG(width: number, height: number, rgba: Uint8Array): Uint8Array {
  // Construct filtered scanlines (filter type 0 for each row)
  const filteredData = new Uint8Array(height * ROW_SIZE);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * ROW_SIZE;
    filteredData[rowOffset] = 0; // filter type 0: None
    const srcOffset = y * width * BYTES_PER_PIXEL;
    filteredData.set(rgba.subarray(srcOffset, srcOffset + width * BYTES_PER_PIXEL), rowOffset + 1);
  }

  const compressed = zlib.deflateSync(filteredData, { level: 6 });

  // PNG Signature
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk data
  const ihdrData = new Uint8Array(13);
  writeUint32BE(ihdrData, 0, width);
  writeUint32BE(ihdrData, 4, height);
  ihdrData[8] = 8;  // bit depth
  ihdrData[9] = 6;  // color type: RGBA
  ihdrData[10] = 0; // compression method
  ihdrData[11] = 0; // filter method
  ihdrData[12] = 0; // interlace method

  const ihdrChunk = createChunk("IHDR", ihdrData);
  const idatChunk = createChunk("IDAT", compressed);
  const iendChunk = createChunk("IEND", new Uint8Array(0));

  const totalLength = signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const result = new Uint8Array(totalLength);
  let offset = 0;
  result.set(signature, offset); offset += signature.length;
  result.set(ihdrChunk, offset); offset += ihdrChunk.length;
  result.set(idatChunk, offset); offset += idatChunk.length;
  result.set(iendChunk, offset);

  return result;
}

// --- 2. DRAWING HELPERS ---

interface Color {
  r: number;
  g: number;
  b: number;
  a?: number;
}

const BLACK: Color = { r: 20, g: 20, b: 20, a: 255 };
const RED: Color = { r: 178, g: 34, b: 52, a: 255 };
const PAPER: Color = { r: 245, g: 242, b: 235, a: 255 };

function setPixel(x: number, y: number, color: Color) {
  if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) return;
  const idx = (y * WIDTH + x) * BYTES_PER_PIXEL;
  const alpha = (color.a !== undefined ? color.a : 255) / 255;
  if (alpha === 1) {
    pixelBuffer[idx] = color.r;
    pixelBuffer[idx + 1] = color.g;
    pixelBuffer[idx + 2] = color.b;
    pixelBuffer[idx + 3] = 255;
  } else {
    // alpha blend over existing
    const invAlpha = 1 - alpha;
    pixelBuffer[idx] = Math.round(color.r * alpha + pixelBuffer[idx] * invAlpha);
    pixelBuffer[idx + 1] = Math.round(color.g * alpha + pixelBuffer[idx + 1] * invAlpha);
    pixelBuffer[idx + 2] = Math.round(color.b * alpha + pixelBuffer[idx + 2] * invAlpha);
    pixelBuffer[idx + 3] = 255;
  }
}

function fillRect(x: number, y: number, w: number, h: number, color: Color) {
  const x0 = Math.max(0, Math.min(WIDTH, x));
  const x1 = Math.max(0, Math.min(WIDTH, x + w));
  const y0 = Math.max(0, Math.min(HEIGHT, y));
  const y1 = Math.max(0, Math.min(HEIGHT, y + h));

  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      setPixel(px, py, color);
    }
  }
}

function drawLine(x0: number, y0: number, x1: number, y1: number, color: Color, thickness: number = 1) {
  if (thickness <= 1) {
    let dx = Math.abs(x1 - x0);
    let dy = Math.abs(y1 - y0);
    let sx = (x0 < x1) ? 1 : -1;
    let sy = (y0 < y1) ? 1 : -1;
    let err = dx - dy;

    let cx = x0;
    let cy = y0;

    while (true) {
      setPixel(cx, cy, color);
      if (cx === x1 && cy === y1) break;
      let e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        cx += sx;
      }
      if (e2 < dx) {
        err += dx;
        cy += sy;
      }
    }
  } else {
    // Thick line via rects or simple disk stamping
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.sqrt(dx * dx + dy * dy);
    const steps = Math.max(1, Math.ceil(length));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const cx = Math.round(x0 + t * dx);
      const cy = Math.round(y0 + t * dy);
      fillRect(cx - Math.floor(thickness / 2), cy - Math.floor(thickness / 2), thickness, thickness, color);
    }
  }
}

interface Point {
  x: number;
  y: number;
}

function fillTriangle(p0: Point, p1: Point, p2: Point, color: Color) {
  // Sort points by y ascending: p0.y <= p1.y <= p2.y
  let pts = [p0, p1, p2];
  pts.sort((a, b) => a.y - b.y);
  const [a, b, c] = pts;

  const totalHeight = c.y - a.y;
  if (totalHeight === 0) return;

  for (let y = a.y; y <= c.y; y++) {
    if (y < 0 || y >= HEIGHT) continue;
    const secondHalf = y > b.y || b.y === a.y;
    const segmentHeight = secondHalf ? c.y - b.y : b.y - a.y;
    if (segmentHeight === 0) continue;

    const alpha = (y - a.y) / totalHeight;
    const beta = (y - (secondHalf ? b.y : a.y)) / segmentHeight;

    let ax_x = a.x + (c.x - a.x) * alpha;
    let bx_x = secondHalf ? b.x + (c.x - b.x) * beta : a.x + (b.x - a.x) * beta;

    if (ax_x > bx_x) {
      let temp = ax_x;
      ax_x = bx_x;
      bx_x = temp;
    }

    const startX = Math.max(0, Math.ceil(ax_x));
    const endX = Math.min(WIDTH, Math.floor(bx_x));

    for (let x = startX; x <= endX; x++) {
      setPixel(x, y, color);
    }
  }
}

// --- 3. BITMAP FONT & TEXT HELPERS ---

const FONT_DATA: { [char: string]: number[] } = {
  'A': [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'B': [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  'C': [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  'D': [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  'G': [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0e],
  'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'I': [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  'J': [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'P': [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  'Q': [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  'R': [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  'S': [0x0e, 0x11, 0x10, 0x0e, 0x01, 0x11, 0x0e],
  'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'V': [0x11, 0x11, 0x11, 0x11, 0x0a, 0x0a, 0x04],
  'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  'X': [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  'Z': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x13, 0x15, 0x15, 0x15, 0x19, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1f, 0x01, 0x02, 0x0e, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x0e, 0x10, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x01, 0x0e],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06],
  ',': [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x0c],
  '\'': [0x04, 0x04, 0x02, 0x00, 0x00, 0x00, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  ':': [0x00, 0x06, 0x06, 0x00, 0x06, 0x06, 0x00],
  '/': [0x01, 0x02, 0x04, 0x08, 0x10, 0x00, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  '%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
  '$': [0x04, 0x0e, 0x15, 0x0e, 0x15, 0x0e, 0x04],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  '—': [0x00, 0x00, 0x00, 0x1f, 0x1f, 0x00, 0x00]
};

function drawText(x: number, y: number, text: string, scale: number, color: Color): number {
  const upper = text.toUpperCase();
  let cursorX = x;
  const charWidth = 5 * scale;
  const charSpacing = 1 * scale;

  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    const glyph = FONT_DATA[ch] || FONT_DATA['?'];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if ((bits & (1 << (4 - col))) !== 0) {
          fillRect(cursorX + col * scale, y + row * scale, scale, scale, color);
        }
      }
    }
    cursorX += charWidth + charSpacing;
  }
  return cursorX;
}

function drawTextWrapped(x: number, y: number, text: string, scale: number, color: Color, maxWidthChars: number): number {
  const upper = text.toUpperCase();
  const words = upper.split(" ");
  const charWidth = 5 * scale;
  const charSpacing = 1 * scale;
  const spaceWidth = charWidth + charSpacing;
  const lineHeight = 7 * scale + 3 * scale; // character height + line gap

  let currentLineWords: string[] = [];
  let currentLineWidth = 0;

  let cursorY = y;

  function renderLine(wordsArr: string[]) {
    let lineStr = wordsArr.join(" ");
    drawText(x, cursorY, lineStr, scale, color);
    cursorY += lineHeight;
  }

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const wordLen = word.length;
    const wordWidth = wordLen * charWidth + (wordLen - 1) * charSpacing;

    const testWidth = currentLineWords.length === 0 
      ? wordWidth 
      + currentLineWidth 
      : currentLineWidth + spaceWidth + wordWidth;

    if (currentLineWords.length > 0 && testWidth > maxWidthChars * spaceWidth) {
      renderLine(currentLineWords);
      currentLineWords = [word];
      currentLineWidth = wordWidth;
    } else {
      if (currentLineWords.length > 0) {
        currentLineWidth += spaceWidth + wordWidth;
      } else {
        currentLineWidth = wordWidth;
      }
      currentLineWords.push(word);
    }
  }

  if (currentLineWords.length > 0) {
    renderLine(currentLineWords);
  }

  return cursorY;
}

// --- 4. PAGE FRAME & MASTHEAD ---

// Outer border frame
fillRect(20, 20, WIDTH - 40, HEIGHT - 40, PAPER);
// Thin outer black border line
drawLine(20, 20, WIDTH - 21, 20, BLACK, 1);
drawLine(20, HEIGHT - 21, WIDTH - 21, HEIGHT - 21, BLACK, 1);
drawLine(20, 20, 20, HEIGHT - 21, BLACK, 1);
drawLine(WIDTH - 21, 20, WIDTH - 21, HEIGHT - 21, BLACK, 1);

// Thin double rule lines near the top
drawLine(30, 30, WIDTH - 31, 30, BLACK, 1);
drawLine(30, 33, WIDTH - 31, 33, BLACK, 1);

// Masthead title centered: "THE WORLD INSIDE ONE PICTURE" or "THE WORLD IN ONE PICTURE"
const mastheadText = "THE WORLD IN ONE PICTURE";
const mastheadScale = 5;
const mastheadWidth = mastheadText.length * (5 * mastheadScale + 1 * mastheadScale);
const mastheadX = Math.round((WIDTH - mastheadWidth) / 2);
drawText(mastheadX, 48, mastheadText, mastheadScale, BLACK);

// Red rule under it
fillRect(30, 92, WIDTH - 60, 3, RED);

// Dateline and left/right small tags
const datelineText = "SATURDAY - 5 DECEMBER 2026";
const datelineScale = 2;
const datelineWidth = datelineText.length * (5 * datelineScale + 1 * datelineScale);
const datelineX = Math.round((WIDTH - datelineWidth) / 2);
drawText(datelineX, 102, datelineText, datelineScale, BLACK);

drawText(35, 102, "ONE IMAGE", 2, BLACK);
const rightTag = "ONE DAY";
const rightTagWidth = rightTag.length * (5 * 2 + 1 * 2);
drawText(WIDTH - 35 - rightTagWidth, 102, rightTag, 2, BLACK);

// Another thin rule below dateline
drawLine(30, 122, WIDTH - 31, 122, BLACK, 1);

// --- 5. LEAD STORY BLOCK (TOP HALF OF PAGE) ---

// Kicker in red
drawText(40, 140, "STRAIT OF HORMUZ", 3, RED);

// Headline, largest text on the page, wrapped
const headlineText = "U.S. F-16 DOWN NEAR HORMUZ";
// Let's draw headline wrapped or large
const headlineY = drawTextWrapped(40, 168, headlineText, 4, BLACK, 22);

// Sub-headline
const subheadText = "PILOT RESCUED AT SEA AS TRUMP WARNS TEHRAN OF MORE STRIKES";
const subheadY = drawTextWrapped(40, headlineY + 8, subheadText, 2, BLACK, 55);

// Illustration to the right of the headline text
// Illus bounding box: approx x: 650 to 980, y: 140 to 360
// Flat illustration: fighter-jet silhouette drawn from filled polygons (nose, swept wings, tail fin) in ink black with a red afterburner triangle, above 3 wavy sea lines, and a small rescue ring.

// Fighter jet polygon coordinates (scaled & positioned around x=780, y=210)
// Nose pointing left or right? Let's point left or right. Let's point up-left or horizontal right. Let's point right: nose at (860, 190), tail at (700, 210)
// Or classic top-down / profile fighter silhouette:
// Center around x=790, y=210
const jetNose: Point = { x: 880, y: 200 };
const jetTipTop: Point = { x: 790, y: 175 };
const jetTipBot: Point = { x: 790, y: 225 };
const jetTailTop: Point = { x: 710, y: 165 };
const jetTailBot: Point = { x: 710, y: 235 };
const jetWingLeftTip: Point = { x: 760, y: 140 };
const jetWingRightTip: Point = { x: 760, y: 260 };

// Draw main fuselage / body polygons
fillTriangle({ x: 880, y: 200 }, { x: 780, y: 185 }, { x: 780, y: 215 }, BLACK); // nose cone
fillTriangle({ x: 780, y: 185 }, { x: 780, y: 215 }, { x: 710, y: 200 }, BLACK); // mid fuselage
// Left wing
fillTriangle({ x: 790, y: 200 }, { x: 730, y: 200 }, { x: 750, y: 145 }, BLACK);
// Right wing
fillTriangle({ x: 790, y: 200 }, { x: 730, y: 200 }, { x: 750, y: 255 }, BLACK);
// Tail fins
fillTriangle({ x: 720, y: 200 }, { x: 700, y: 175 }, { x: 710, y: 200 }, BLACK);
fillTriangle({ x: 720, y: 200 }, { x: 700, y: 225 }, { x: 710, y: 200 }, BLACK);

// Red afterburner triangle behind tail
fillTriangle({ x: 710, y: 190 }, { x: 680, y: 200 }, { x: 710, y: 210 }, RED);

// 3 wavy sea lines below the jet (around y = 270, 290, 310)
for (let waveIdx = 0; waveIdx < 3; waveIdx++) {
  const wy = 265 + waveIdx * 20;
  const startX = 660;
  const endX = 940;
  // Draw wave as a series of short diagonal line segments or sine-like segments
  for (let wx = startX; wx < endX; wx += 16) {
    drawLine(wx, wy, wx + 8, wy - 6, BLACK, 2);
    drawLine(wx + 8, wy - 6, wx + 16, wy, BLACK, 2);
  }
}

// Small rescue ring (two concentric circles drawn as thick ring of pixels) floating on the waves around x=830, y=290
const ringCenterX = 830;
const ringCenterY = 285;
const ringOuterR = 14;
const ringInnerR = 8;
for (let ry = ringCenterY - ringOuterR - 2; ry <= ringCenterY + ringOuterR + 2; ry++) {
  for (let rx = ringCenterX - ringOuterR - 2; rx <= ringCenterX + ringOuterR + 2; rx++) {
    const distSq = (rx - ringCenterX) * (rx - ringCenterX) + (ry - ringCenterY) * (ry - ringCenterY);
    const outerSq = ringOuterR * ringOuterR;
    const innerSq = ringInnerR * ringInnerR;
    if (distSq <= outerSq && distSq >= innerSq) {
      // alternate red and white blocks or solid red
      const angle = Math.atan2(ry - ringCenterY, rx - ringCenterX);
      if (Math.floor(angle * 4) % 2 === 0) {
        setPixel(rx, ry, RED);
      } else {
        setPixel(rx, ry, BLACK);
      }
    }
  }
}

// Two short body lines in small text below lead story
const bodyYStart = Math.max(subheadY + 15, 335);
const bodyLine1 = "A U.S. FIGHTER JET CRASHED NEAR THE STRAIT OF HORMUZ ON FRIDAY.";
const bodyLine2 = "A DRONE BOAT PULLED THE PILOT FROM THE SEA, ALIVE AND IN GOOD SHAPE.";
const bodyEnd1 = drawTextWrapped(40, bodyYStart, bodyLine1, 2, BLACK, 95);
drawTextWrapped(40, bodyEnd1 + 6, bodyLine2, 2, BLACK, 95);

// Horizontal separator line across the page
drawLine(30, 410, WIDTH - 31, 410, BLACK, 2);

// === PANELS ===
// Row 1: y = 425 to 680
// Row 2: y = 695 to 950
// 3 panels per row: width = 304 each, gaps = 20, margins left/right = 40 (or 35/30)
// Total width = 1024. Margins: left 30, right 30. Remaining width = 964.
// 3 panels: 3 * 304 = 912. Remaining space for 2 gaps = 52 -> gap = 26.
// Let's check coordinates:
// Col 0: x = 30, w = 304 (x: 30 to 334)
// Col 1: x = 360, w = 304 (x: 360 to 664)
// Col 2: x = 690, w = 304 (x: 690 to 994)
// Row 1: y = 425 to 675 (h = 250)
// Row 2: y = 690 to 940 (h = 250)

const panelRows = [
  // Row 1
  [
    {
      label: "CHINA",
      headline: "TUNNEL FIRE KILLS 26",
      line: "TRUCK BLAZE TRAPS TRAFFIC IN FUJIAN",
      iconType: "flame"
    },
    {
      label: "WASHINGTON",
      headline: "BOLTON JAILED 6 MONTHS",
      line: "EX-TRUMP ADVISER SENTENCED OVER SECRET DIARIES",
      iconType: "courthouse"
    },
    {
      label: "RUSSIA",
      headline: "BLAST AT NUCLEAR CENTRE",
      line: "FIVE DEAD AT SAROV WEAPONS SITE - MISSILES HIT KYIV",
      iconType: "radiation"
    }
  ],
  // Row 2
  [
    {
      label: "INDONESIA",
      headline: "PAPUA RIOTS KILL 64",
      line: "TWO DAYS OF UNREST DISPLACE THOUSANDS",
      iconType: "palm"
    },
    {
      label: "PAKISTAN",
      headline: "HOSTAGES AT GIANT MINE",
      line: "SEPARATISTS SEIZE BARRICK REKO DIQ CAMP",
      iconType: "pickaxe"
    },
    {
      label: "EUROPE",
      headline: "LEADERS DENY FAKE CALL",
      line: "LONDON AND PARIS CALL KREMLIN TRANSCRIPT A FORGERY",
      iconType: "telephone"
    }
  ]
];

const pXs = [30, 360, 690];
const pWidth = 304;
const pHeights = 245;
const pYs = [425, 685];

for (let r = 0; r < 2; r++) {
  const py = pYs[r];
  for (let c = 0; c < 3; c++) {
    const px = pXs[c];
    const data = panelRows[r][c];

    // Panel border box (thin black border)
    fillRect(px, py, pWidth, pHeights, PAPER);
    // Draw thin black border rectangle
    drawLine(px, py, px + pWidth, py, BLACK, 1);
    drawLine(px, py + pHeights, px + pWidth, py + pHeights, BLACK, 1);
    drawLine(px, py, px, py + pHeights, BLACK, 1);
    drawLine(px + pWidth, py, px + pWidth, py + pHeights, BLACK, 1);

    // Small red section label box & text
    const labelText = data.label;
    const labelScale = 2;
    const labelW = labelText.length * (5 * labelScale + 1 * labelScale) + 6;
    const labelH = 7 * labelScale + 4;
    fillRect(px + 10, py + 10, labelW, labelH, RED);
    drawText(px + 13, py + 12, labelText, labelScale, { r: 255, g: 255, b: 255, a: 255 });

    // Icon position on top right of panel: x = px + pWidth - 45, y = py + 12
    const ix = px + pWidth - 45;
    const iy = py + 18;
    if (data.iconType === "flame") {
      // Flame triangle (ink black or red)
      fillTriangle({ x: ix + 12, y: iy + 2 }, { x: ix + 2, y: iy + 22 }, { x: ix + 22, y: iy + 22 }, RED);
      fillTriangle({ x: ix + 12, y: iy + 8 }, { x: ix + 7, y: iy + 22 }, { x: ix + 17, y: iy + 22 }, BLACK);
    } else if (data.iconType === "courthouse") {
      // Courthouse columns: base line, top pediment, 3 vertical pillar lines
      fillRect(ix, iy + 20, 24, 3, BLACK);
      fillRect(ix + 2, iy + 6, 2, 14, BLACK);
      fillRect(ix + 11, iy + 6, 2, 14, BLACK);
      fillRect(ix + 20, iy + 6, 2, 14, BLACK);
      fillRect(ix, iy + 3, 24, 3, BLACK);
      fillTriangle({ x: ix + 12, y: iy - 3 }, { x: ix, y: iy + 3 }, { x: ix + 24, y: iy + 3 }, RED);
    } else if (data.iconType === "radiation") {
      // Radiation trefoil / starburst
      // Circle center at ix+12, iy+10
      const rcx = ix + 12;
      const rcy = iy + 10;
      // 3 lobes
      fillTriangle({ x: rcx, y: rcy }, { x: rcx - 8, y: rcy - 10 }, { x: rcx - 2, y: rcy - 12 }, BLACK);
      fillTriangle({ x: rcx, y: rcy }, { x: rcx + 8, y: rcy - 10 }, { x: rcx + 2, y: rcy - 12 }, BLACK);
      fillTriangle({ x: rcx, y: rcy }, { x: rcx - 6, y: rcy + 10 }, { x: rcx + 6, y: rcy + 10 }, RED);
      // Small center dot
      fillRect(rcx - 2, rcy - 2, 4, 4, BLACK);
    } else if (data.iconType === "palm") {
      // Palm/tree: trunk + fronds
      fillRect(ix + 10, iy + 8, 4, 14, BLACK);
      fillTriangle({ x: ix + 12, y: iy }, { x: ix - 2, y: iy + 6 }, { x: ix + 12, y: iy + 8 }, RED);
      fillTriangle({ x: ix + 12, y: iy }, { x: ix + 26, y: iy + 6 }, { x: ix + 12, y: iy + 8 }, RED);
    } else if (data.iconType === "pickaxe") {
      // Pickaxe or mountain
      fillTriangle({ x: ix + 12, y: iy }, { x: ix, y: iy + 22 }, { x: ix + 24, y: iy + 22 }, BLACK);
      fillTriangle({ x: ix + 12, y: iy + 6 }, { x: ix + 6, y: iy + 22 }, { x: ix + 18, y: iy + 22 }, RED);
    } else if (data.iconType === "telephone") {
      // Telephone handset or speech bubble
      fillRect(ix + 4, iy + 6, 16, 10, BLACK);
      fillTriangle({ x: ix + 8, y: iy + 16 }, { x: ix + 4, y: iy + 22 }, { x: ix + 12, y: iy + 16 }, RED);
    }

    // Headline (wrapped)
    // Scale 2: char width 10+2=12. Max width chars ~ 24 for 304px width.
    const headY = py + 48;
    const wrappedHeadBottom = drawTextWrapped(px + 12, headY, data.headline, 2, BLACK, 23);

    // Grey-dark line of text
    // Scale 1 or 2? Let's use scale 1 or 2. If scale 1: 6px per char, very compact. If scale 2: 12px per char.
    // Let's use scale 1 for sub-line so it fits nicely and looks like a fine news descriptor, or scale 2 if readable.
    // Wait, requirement says: "one smaller grey-dark line of text". Let's use scale 1 with a dark grey color (e.g. {r: 80, g: 80, b: 80, a: 255}) or scale 2.
    // Actually, let's use scale 1, or scale 2 with max chars 35. Let's use scale 1 (or scale 1.5 if integer scale). Our drawText takes integer scale. Scale 1 is 5x7 pixels per char.
    // Let's use scale 1 with dark grey color: { r: 70, g: 70, b: 70, a: 255 }.
    const subLineY = Math.max(wrappedHeadBottom + 8, py + 130);
    drawTextWrapped(px + 12, subLineY, data.line, 1, { r: 70, g: 70, b: 70, a: 255 }, 42);
  }
}


// === TICKER ===
// Black band across the bottom of the page
const tickerBandY = 954;
const tickerBandH = 70;
fillRect(20, tickerBandY, WIDTH - 40, tickerBandH, BLACK);

// White text inside the ticker band:
const line1 = "S+P 500 -1.47% / NASDAQ -2.37% / NIKKEI -2.70%";
const line2 = "BRENT $91.63 / GOLD $3,783 +0.33%";

const tickerScale = 2; // char width 12px
const lineHeight = 22; 

const l1W = line1.length * (5 * tickerScale + 1 * tickerScale);
const l2W = line2.length * (5 * tickerScale + 1 * tickerScale);

const l1X = Math.round((WIDTH - l1W) / 2);
const l2X = Math.round((WIDTH - l2W) / 2);

const startY = tickerBandY + 12;
drawText(l1X, startY, line1, tickerScale, { r: 255, g: 255, b: 255, a: 255 });
drawText(l2X, startY + lineHeight, line2, tickerScale, { r: 255, g: 255, b: 255, a: 255 });

// Small centred line above the band
const finallyText = "AND FINALLY: THE WORLD'S LARGEST WILDLIFE CROSSING OPENS IN CALIFORNIA";
const finallyScale = 1;
const finallyTextW = finallyText.length * (5 * finallyScale + 1 * finallyScale);
const finallyTextX = Math.round((WIDTH - finallyTextW) / 2);
drawText(finallyTextX, 935, finallyText, finallyScale, BLACK);

// End program by encoding and writing the PNG
const pngBytes = encodePNG(WIDTH, HEIGHT, pixelBuffer);
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true });
}
fs.writeFileSync(`${outputDir}/entry.png`, pngBytes);
console.log(`Successfully generated newspaper entry at ${outputDir}/entry.png`);
