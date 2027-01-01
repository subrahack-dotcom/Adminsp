// The picture above a bot's purchase message, made ready in the browser: a phone photo of many megabytes becomes a JPEG small enough
// to send. The server takes at most 700 KB (MAX_IMAGE_BYTES in server/src/bot/notice-image.js); keep this below it.
const TARGET_BYTES = 600 * 1024;
// Telegram shows a picture at most 1280 pixels wide, so more would only be thrown away.
const LONGEST_SIDE = 1280;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** The size a picture is drawn at: as it is, or made smaller so its longest side fits. */
export function fitSize(width: number, height: number, longest = LONGEST_SIDE): { width: number; height: number } {
  const scale = Math.min(1, longest / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function readPicture(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.addEventListener("load", () => resolve(img));
    img.addEventListener("error", () => reject(new Error("This image could not be opened. Choose a JPG or PNG image.")));
    img.src = url;
  });
}

/** The chosen file as the server wants it: base64 of a JPEG. Throws in the owner's words when it cannot be used. */
export async function prepareImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Choose a JPG or PNG image");
  if (file.size > MAX_FILE_BYTES) throw new Error("This image is larger than 25 MB. Choose a smaller one.");
  const url = URL.createObjectURL(file);
  try {
    const img = await readPicture(url);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("This image could not be opened. Choose a JPG or PNG image.");
    for (const longest of [LONGEST_SIDE, 960, 640]) {
      const canvas = document.createElement("canvas");
      Object.assign(canvas, fitSize(img.naturalWidth, img.naturalHeight, longest));
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      // A JPEG has no see-through parts: they become white instead of black.
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.9, 0.8, 0.65]) {
        const base64 = canvas.toDataURL("image/jpeg", quality).replace(/^data:[^,]*,/, "");
        if (base64.length * 0.75 <= TARGET_BYTES) return base64;
      }
    }
    throw new Error("This image could not be made small enough. Choose another one.");
  } finally { URL.revokeObjectURL(url); }
}
