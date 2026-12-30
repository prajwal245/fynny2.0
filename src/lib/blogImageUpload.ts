import { supabase } from "@/integrations/supabase/client";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Every image format we accept in blog uploads. */
export const IMAGE_ACCEPT =
  "image/*,.jpg,.jpeg,.png,.gif,.webp,.avif,.svg,.bmp,.tif,.tiff,.ico,.heic,.heif,.jfif,.apng";

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB

const EXT_FALLBACK: Record<string, string> = {
  heic: "image/heic",
  heif: "image/heif",
  jfif: "image/jpeg",
  avif: "image/avif",
  svg: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
  ico: "image/x-icon",
  bmp: "image/bmp",
  apng: "image/apng",
};

function extOf(name: string) {
  return (name.split(".").pop() ?? "").toLowerCase();
}

/** Returns an error message when the file cannot be uploaded, otherwise null. */
export function validateImageFile(file: File): string | null {
  const ext = extOf(file.name);
  const looksLikeImage = file.type.startsWith("image/") || ext in EXT_FALLBACK;
  if (!looksLikeImage) return "That file is not an image. Pick a JPG, PNG, GIF, WebP, AVIF, SVG, HEIC, TIFF or BMP file.";
  if (file.size > MAX_IMAGE_BYTES) return "Image is larger than 20 MB. Please compress it and try again.";
  return null;
}

/** Widest an article shows an image (1280px box); larger originals only slow the page down. */
const MAX_WIDTH = 1600;

/**
 * Shrinks a photo or screenshot to WebP before upload. Animations, vectors and
 * formats the browser cannot draw are uploaded unchanged, and so is any file
 * that would not get smaller.
 */
export async function compressForWeb(file: File): Promise<File> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || typeof createImageBitmap !== "function") return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_WIDTH / bmp.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.82));
    // Browsers that cannot write WebP hand back a PNG instead.
    if (!blob || blob.type !== "image/webp" || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".webp", { type: "image/webp" });
  } catch {
    return file;
  }
}

export async function uploadBlogImage(
  original: File,
  folder: "cover" | "content",
): Promise<string | null> {
  const file = await compressForWeb(original);
  const ext = extOf(file.name) || "jpg";
  const contentType = file.type || EXT_FALLBACK[ext] || "application/octet-stream";
  const path = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const { error } = await supabase.storage
    .from("blog-images")
    .upload(path, file, { upsert: false, contentType });
  if (error) return null;

  const { data: signed } = await supabase.storage
    .from("blog-images")
    .createSignedUrl(path, YEAR_SECONDS);
  if (signed?.signedUrl) return signed.signedUrl;

  const { data } = supabase.storage.from("blog-images").getPublicUrl(path);
  return data.publicUrl;
}
