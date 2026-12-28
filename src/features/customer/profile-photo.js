import { validFile } from "@/shared/http/self-service";

function dimensions(bytes, type) {
  const view = new DataView(bytes.buffer);
  const ascii = (at, length) =>
    String.fromCharCode(...bytes.subarray(at, at + length));
  const uint = (at) => view.getUint32(at, true);
  if (type === "image/png") {
    if (
      ascii(0, 8) !== "\x89PNG\r\n\x1a\n" ||
      ascii(12, 4) !== "IHDR" ||
      view.getUint32(8) !== 13
    )
      return;
    for (let at = 8; at + 12 <= bytes.length;) {
      const size = view.getUint32(at);
      const chunk = ascii(at + 4, 4);
      if (chunk === "acTL" || chunk === "fcTL" || chunk === "fdAT") return;
      at += size + 12;
      if (chunk === "IEND" && at === bytes.length)
        return [view.getUint32(16), view.getUint32(20)];
    }
  }
  if (type === "image/jpeg") {
    if (
      ascii(0, 3) !== "\xff\xd8\xff" ||
      ascii(bytes.length - 2, 2) !== "\xff\xd9"
    )
      return;
    for (let at = 2; at < bytes.length;) {
      if (bytes[at++] !== 255) return;
      while (bytes[at] === 255) at++;
      const marker = bytes[at++];
      const length = view.getUint16(at);
      if (length < 2 || at + length > bytes.length) return;
      if ([192, 193, 194].includes(marker) && length >= 8)
        return [view.getUint16(at + 5), view.getUint16(at + 3)];
      if (marker === 218) return;
      at += length;
    }
  }
  if (type === "image/webp") {
    if (
      ascii(0, 4) !== "RIFF" ||
      uint(4) + 8 !== bytes.length ||
      ascii(8, 4) !== "WEBP"
    )
      return;
    const kind = ascii(12, 4);
    if (kind === "VP8X") {
      if (bytes[20] & 2) return;
      return [(uint(24) & 0xffffff) + 1, (uint(27) & 0xffffff) + 1];
    }
    if (kind === "VP8 " && ascii(23, 3) === "\x9d\x01\x2a")
      return [
        view.getUint16(26, true) & 16383,
        view.getUint16(28, true) & 16383,
      ];
    if (kind === "VP8L" && bytes[20] === 47)
      return [(uint(21) & 16383) + 1, ((uint(21) >> 14) & 16383) + 1];
  }
}
export async function checkPhoto(file) {
  if (!validFile(file)) return false;
  try {
    const size = dimensions(
      new Uint8Array(await file.arrayBuffer()),
      file.type,
    );
    if (
      !size ||
      size.some((n) => n < 1 || n > 8192) ||
      size[0] * size[1] > 16000000
    )
      return false;
    const image = await createImageBitmap(file);
    try {
      return (
        image.width > 0 &&
        image.height > 0 &&
        image.width * image.height <= 16000000 &&
        Math.max(image.width, image.height) <= 8192
      );
    } finally {
      image.close();
    }
  } catch {
    return false;
  }
}
