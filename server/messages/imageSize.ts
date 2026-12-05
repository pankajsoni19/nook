import { MESSAGE_LIMITS } from "../../shared/messages";

/**
 * An image's width and height from its header bytes (docs/plan/MESSAGES.md §8.2, D1553, T784): PNG,
 * JPEG, GIF and WebP, read from the stored object on the server, never from the client. Nothing is
 * decoded: PNG's IHDR, GIF's logical screen, WebP's VP8/VP8L/VP8X header, and JPEG's first start-of-frame
 * segment found by walking segment lengths. The caller reads at most `IMAGE_HEADER_BYTES` from the
 * start (a JPEG whose metadata pushes the frame header further gets no dimensions). A side of 0 or above
 * `MESSAGE_LIMITS.imageSideMax`, or a malformed header, gives null: the timeline then shows a fixed box.
 */

/** How much of an object is read to find its dimensions. */
export const IMAGE_HEADER_BYTES = 256 * 1024;

export type ImageSize = { width: number; height: number };

const ascii = (bytes: Uint8Array, from: number, length: number) => String.fromCharCode(...bytes.subarray(from, from + length));

function sane(width: number, height: number): ImageSize | null {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < 1 || height < 1 || width > MESSAGE_LIMITS.imageSideMax || height > MESSAGE_LIMITS.imageSideMax) return null;
  return { width, height };
}

export function imageSize(bytes: Uint8Array): ImageSize | null {
  const u16be = (offset: number) => (bytes[offset]! << 8) | bytes[offset + 1]!;
  const u16le = (offset: number) => bytes[offset]! | (bytes[offset + 1]! << 8);
  const u24le = (offset: number) => u16le(offset) | (bytes[offset + 2]! << 16);
  const u32be = (offset: number) => ((bytes[offset]! << 24) >>> 0) + (bytes[offset + 1]! << 16) + (bytes[offset + 2]! << 8) + bytes[offset + 3]!;
  // PNG: signature, then IHDR is always the first chunk.
  if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === "PNG" && ascii(bytes, 12, 4) === "IHDR") return sane(u32be(16), u32be(20));
  // GIF87a / GIF89a: the logical screen's width and height.
  if (bytes.length >= 10 && (ascii(bytes, 0, 6) === "GIF87a" || ascii(bytes, 0, 6) === "GIF89a")) return sane(u16le(6), u16le(8));
  // WebP: RIFF....WEBP and one of three chunk kinds.
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8X") return sane(u24le(24) + 1, u24le(27) + 1);
    if (chunk === "VP8L") {
      if (bytes[20] !== 0x2f) return null;
      const bits = (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
      return sane((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === "VP8 ") {
      // Frame tag (3 bytes) then the key frame start code 9d 01 2a.
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      return sane(u16le(26) & 0x3fff, u16le(28) & 0x3fff);
    }
    return null;
  }
  // JPEG: SOI, then segments until a start-of-frame (SOF0–SOF15 but DHT C4, JPG C8, DAC CC).
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1]!;
      if (marker === 0xff) { offset += 1; continue; }
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { offset += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) return null;
      const length = u16be(offset + 2);
      if (length < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return sane(u16be(offset + 7), u16be(offset + 5));
      offset += 2 + length;
    }
    return null;
  }
  return null;
}

/** The MIME types whose dimensions are read (the app's sniffed types for pictures). */
export const MEASURED_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
