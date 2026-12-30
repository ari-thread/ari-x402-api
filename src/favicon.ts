// Minimal valid 16x16 PNG wrapped in a valid ICO header (for /favicon.ico)
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0f172a"/><path d="M8 10h16v3H11v4h10v3H11v5H8V10z" fill="#f59e0b"/></svg>`;

// 16x16 1-bit BMP-in-ICO (198 bytes) — universally valid ICO binary
export function buildFaviconIco(): Uint8Array {
  const ico = new Uint8Array(6 + 16 + 40 + 8 + 64 + 64);
  const v = new DataView(ico.buffer);
  // ICONDIR
  v.setUint16(0, 0, true); // reserved
  v.setUint16(2, 1, true); // type 1 = ICO
  v.setUint16(4, 1, true); // 1 image
  // ICONDIRENTRY
  ico[6] = 16; // width
  ico[7] = 16; // height
  ico[8] = 2;  // colors
  ico[9] = 0;
  v.setUint16(10, 1, true); // planes
  v.setUint16(12, 1, true); // bpp
  v.setUint32(14, 40 + 8 + 64 + 64, true); // image size
  v.setUint32(18, 22, true); // offset
  // BITMAPINFOHEADER
  v.setUint32(22, 40, true);
  v.setInt32(26, 16, true);
  v.setInt32(30, 32, true); // height * 2
  v.setUint16(34, 1, true);
  v.setUint16(36, 1, true);
  v.setUint32(38, 0, true);
  v.setUint32(42, 128, true);
  // Color table (BGRA): 0 = #0f172a, 1 = #f59e0b
  ico.set([0x2a, 0x17, 0x0f, 0x00, 0x0b, 0x9e, 0xf5, 0x00], 62);
  // XOR bitmap (16 rows bottom-to-top, 4 bytes per row) - draw simple 'F' glyph
  const rows = [
    0x0000, 0x0000, 0x1c00, 0x1c00, 0x1c00, 0x1c00, 0x1ff0, 0x1ff0,
    0x1c00, 0x1c00, 0x1c00, 0x1ffc, 0x1ffc, 0x0000, 0x0000, 0x0000,
  ];
  for (let i = 0; i < 16; i++) {
    ico[70 + i * 4] = (rows[i] >> 8) & 0xff;
    ico[70 + i * 4 + 1] = rows[i] & 0xff;
  }
  // AND mask (all 0 = opaque) already zeroed
  return ico;
}
