import { copyFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const publicDir = new URL("../public/", import.meta.url);
const icon = new URL("logos/Coherence_Logo_Icon.svg", publicDir);
const appIcon = new URL("logos/Coherence_Logo_AppIcon.png", publicDir);
const background = "#3D1F3D";

await copyFile(icon, new URL("favicon.svg", publicDir));

// Use the transparent symbol for browser tabs and the supplied app icon for
// home screens. Apple applies its own corner mask, so flatten the source first.
for (const [name, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["apple-touch-icon.png", 180]]) {
  await sharp(fileURLToPath(appIcon))
    .flatten({ background })
    .resize(size, size)
    .png()
    .toFile(fileURLToPath(new URL(name, publicDir)));
}

// Keep the complete symbol inside the central 80% safe area for Android masks.
const maskableSymbol = await sharp(fileURLToPath(icon))
  .resize(384, 384)
  .png()
  .toBuffer();
await sharp({ create: { width: 512, height: 512, channels: 4, background } })
  .composite([{ input: maskableSymbol, left: 64, top: 64 }])
  .png()
  .toFile(fileURLToPath(new URL("icon-maskable-512.png", publicDir)));

// Modern ICO files can contain PNG frames. Include three native sizes so
// browsers can select a crisp frame rather than stretching a single bitmap.
const sizes = [16, 32, 48];
const frames = await Promise.all(sizes.map((size) =>
  sharp(fileURLToPath(icon)).resize(size, size).png().toBuffer()
));
await writeFile(new URL("favicon-32x32.png", publicDir), frames[1]);
const header = Buffer.alloc(6 + frames.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(frames.length, 4);
let offset = header.length;
frames.forEach((frame, i) => {
  const entry = 6 + i * 16;
  header[entry] = sizes[i];
  header[entry + 1] = sizes[i];
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(frame.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += frame.length;
});
await writeFile(new URL("../src/app/favicon.ico", publicDir), Buffer.concat([header, ...frames]));
console.log("Generated matching favicon, Apple touch icon, and PWA icons.");
