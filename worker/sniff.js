// File type from the first bytes, never from the name or the browser's claim.
// `sniff` is copied from ClientEditor/public/media.js; pdf and docx added for resumes.
const str = (b, o, n = 4) => String.fromCharCode(...b.subarray(o, o + n));

export function sniff(bytes) {
  const b = bytes;
  if (b.length < 12) return 'unknown';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && str(b, 1, 3) === 'PNG') return 'png';
  if (str(b, 0) === 'RIFF' && str(b, 8) === 'WEBP') return 'webp';
  if (str(b, 0) === '%PDF') return 'pdf';
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return 'docx';
  if (str(b, 4) === 'ftyp') {
    const brand = str(b, 8);
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'heic';
    if (brand === 'qt  ') return 'mov';
    return 'mp4';
  }
  return 'unknown';
}

export const TYPES = {
  jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mov: 'video/quicktime', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
