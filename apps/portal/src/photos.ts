/** Photo preparation shared by the customer estimator and the team panel. */
export const UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
// Keeps each upload under the API limit (4 MB on Vercel): large or unsupported images are re-encoded as JPEG.
const MAX_DIRECT_UPLOAD_BYTES = 3 * 1024 * 1024;
export async function prepareImage(file: File): Promise<Blob> {
  if (UPLOAD_TYPES.has(file.type) && file.size <= MAX_DIRECT_UPLOAD_BYTES) return file;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error("Não foi possível ler a imagem " + file.name + ". Use JPEG, PNG ou WebP."); }
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Não foi possível preparar a imagem " + file.name + ".");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Falha ao preparar a imagem " + file.name + ".")), "image/jpeg", 0.85));
  } finally { bitmap.close(); }
}
