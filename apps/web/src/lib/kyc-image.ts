import { KYC_IMAGE_MAX_SIDE, KYC_IMAGE_QUALITY } from "@site-saathi/api/modules/kyc/rules";

/** The size a photo is drawn at: its own size, or shrunk so the longest side is at most `maxSide`. */
export function shrunkSize(width: number, height: number, maxSide = KYC_IMAGE_MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Redraws a KYC photo in the browser before upload (spec 0017, AC-5): turned upright from its camera orientation,
 * shrunk to at most 2000 px on the longest side, and saved as a fresh JPEG at quality 0.85. Drawing to a canvas keeps
 * only the pixels, so the location and camera metadata stay on the device.
 */
export async function shrinkImage(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const { width, height } = shrunkSize(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d canvas");
    // A white ground, so a transparent PNG does not turn black as a JPEG.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("the photo could not be saved as a JPEG"))),
        "image/jpeg",
        KYC_IMAGE_QUALITY,
      );
    });
  } finally {
    bitmap.close();
  }
}
