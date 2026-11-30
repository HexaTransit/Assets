// Images given by contributors. The repository publishes png, jpg and webp only: a vector logo (SVG) is drawn on a
// canvas and sent as a PNG. The SVG is only ever drawn through an <img> (scripts do not run there) and refused when it
// contains scripts or embedded HTML.

export const isSvg = (file) => file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '');

export const UNSAFE_SVG = /<script|<foreignObject|\son\w+\s*=|javascript:/i;

/** Longest side of the PNG made from an SVG, in pixels (the published copy is shrunk anyway). */
export const SVG_SIZE = 512;

export async function svgToPng(file, size = SVG_SIZE) {
  const text = await file.text();
  if (UNSAFE_SVG.test(text)) throw new Error('This SVG contains scripts or embedded HTML: export a plain SVG.');
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('This SVG could not be drawn.'));
      img.src = url;
    });
    const w = img.naturalWidth || size;
    const h = img.naturalHeight || size;
    const scale = size / Math.max(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('This SVG could not be converted.');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Bytes of a chosen image file, converted to PNG when it is an SVG. Returns {bytes, converted}. */
export async function readImage(file) {
  if (isSvg(file)) return { bytes: await svgToPng(file), converted: true };
  return { bytes: new Uint8Array(await file.arrayBuffer()), converted: false };
}
