import { API_URL } from "./config";
import { fileMime, resolveSrc } from "./media";

export const AVATAR_PRESETS = [
  { name: "Pixel Cat", src: "/avatars/pixel-cat.svg" },
  { name: "Code Fox", src: "/avatars/code-fox.svg" },
  { name: "Space Bot", src: "/avatars/space-bot.svg" },
  { name: "Quest Frog", src: "/avatars/quest-frog.svg" },
] as const;
export const DEFAULT_AVATAR = "/avatars/space-bot.svg";
export const AVATAR_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif";

export function avatarSrc(avatar?: string | null): string {
  if (!avatar) return DEFAULT_AVATAR;
  return avatar.startsWith("/api/avatars/") ? API_URL + avatar : resolveSrc(avatar);
}

/** Make a small square profile picture locally before uploading it. */
export async function prepareAvatar(file: File): Promise<Blob> {
  if (!AVATAR_ACCEPT.split(",").includes(fileMime(file))) throw new Error("Choose a PNG, JPEG, WebP, GIF or AVIF picture");
  if (!file.size) throw new Error("This picture is empty");
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose a picture smaller than 10 MB");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("This picture could not be opened. Try another image."));
      image.src = url;
    });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) throw new Error("This picture has no image content");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your browser could not prepare this picture");
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    const result = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
    if (!result || !result.size) throw new Error("Your browser could not prepare this picture");
    return result;
  } finally { URL.revokeObjectURL(url); }
}
