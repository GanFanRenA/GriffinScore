/* house-images.js — house icon asset loader.
 *
 * Reads asset/images/houseImg/manifest.json (colour → file names), randomly
 * chooses one file when a colour has several, fetches the image bytes plus the
 * metadata the PPTX builder needs (MIME type + pixel dimensions), and shrinks
 * oversized photos so exported decks stay reasonably small.
 *
 * Keeping discovery here means the exporter never has to hard-code filenames.
 */
(function (global) {
  "use strict";

  const DEFAULT_ROOT = "asset/images/houseImg";
  const MANIFEST_NAME = "manifest.json";
  const MAX_IMAGE_EDGE = 1600;
  const JPEG_QUALITY = 0.9;
  const manifestCache = new Map();

  /* ------------------------------------------------------------------ *
   * Image metadata
   * ------------------------------------------------------------------ */

  function readU16BE(bytes, offset) {
    return (bytes[offset] << 8) | bytes[offset + 1];
  }

  function readU32BE(bytes, offset) {
    return (
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    );
  }

  function startsWithBytes(bytes, signature) {
    if (bytes.length < signature.length) return false;
    for (let i = 0; i < signature.length; i++) {
      if (bytes[i] !== signature[i]) return false;
    }
    return true;
  }

  function readPngMeta(bytes) {
    if (!startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
    return {
      width: readU32BE(bytes, 16),
      height: readU32BE(bytes, 20),
      contentType: "image/png",
      extension: "png",
    };
  }

  function readGifMeta(bytes) {
    if (!startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) return null;
    return {
      width: readU16BE(bytes, 6),
      height: readU16BE(bytes, 8),
      contentType: "image/gif",
      extension: "gif",
    };
  }

  function readJpegMeta(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      while (i + 1 < bytes.length && bytes[i + 1] === 0xff) i++;
      const marker = bytes[i + 1];
      i += 2;

      // Standalone markers (no length field) and the start of scan.
      if (
        marker === 0x01 ||
        marker === 0xd8 ||
        marker === 0xd9 ||
        marker === 0xda ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        if (marker === 0xd9 || marker === 0xda) break;
        continue;
      }

      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return {
          width: readU16BE(bytes, i + 5),
          height: readU16BE(bytes, i + 3),
          contentType: "image/jpeg",
          extension: "jpg",
        };
      }

      const segmentLength = readU16BE(bytes, i);
      if (segmentLength < 2) break;
      i += segmentLength;
    }
    return null;
  }

  function readImageMeta(bytes) {
    return readPngMeta(bytes) || readJpegMeta(bytes) || readGifMeta(bytes);
  }

  /* ------------------------------------------------------------------ *
   * Manifest / asset loading
   * ------------------------------------------------------------------ */

  function normalizeRoot(root) {
    return String(root || DEFAULT_ROOT).replace(/\/+$/, "");
  }

  async function loadManifest(root) {
    if (!manifestCache.has(root)) {
      const manifestUrl = root + "/" + MANIFEST_NAME;
      manifestCache.set(
        root,
        fetch(manifestUrl)
          .then((res) => {
            if (!res.ok) throw new Error("HouseImages: cannot load " + manifestUrl);
            return res.json();
          })
          .catch((err) => {
            manifestCache.delete(root);
            throw err;
          })
      );
    }
    return manifestCache.get(root);
  }

  function chooseFile(files, random) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error("HouseImages: empty image list.");
    }
    const rng = typeof random === "function" ? random : Math.random;
    const index = Math.min(files.length - 1, Math.floor(rng() * files.length));
    return files[index];
  }

  // Slide logos never need more than ~1600px. Large source photos would make
  // every exported PPTX huge, so downscale them in the browser when possible.
  async function shrinkImage(bytes, meta) {
    if (Math.max(meta.width, meta.height) <= MAX_IMAGE_EDGE) return null;
    if (meta.contentType === "image/gif") return null;
    if (typeof document === "undefined" || typeof Image === "undefined" || typeof URL === "undefined") {
      return null;
    }

    const sourceUrl = URL.createObjectURL(new Blob([bytes], { type: meta.contentType }));
    try {
      const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("HouseImages: cannot decode " + meta.contentType));
        img.src = sourceUrl;
      });
      const scale = MAX_IMAGE_EDGE / Math.max(image.naturalWidth, image.naturalHeight);
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(image, 0, 0, width, height);
      const outputType = meta.contentType === "image/png" ? "image/png" : "image/jpeg";
      const outputBlob = await new Promise((resolve) =>
        canvas.toBlob(resolve, outputType, JPEG_QUALITY)
      );
      if (!outputBlob) return null;
      const outputBytes = new Uint8Array(await outputBlob.arrayBuffer());
      const outputMeta = readImageMeta(outputBytes);
      if (!outputMeta) return null;
      return {
        bytes: outputBytes,
        width: outputMeta.width,
        height: outputMeta.height,
        contentType: outputMeta.contentType,
        extension: outputMeta.extension,
      };
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  }

  async function loadImage(url, fileName) {
    const res = await fetch(url);
    if (!res.ok) throw new Error("HouseImages: cannot load " + url);
    let bytes = new Uint8Array(await res.arrayBuffer());
    let meta = readImageMeta(bytes);
    if (!meta) throw new Error("HouseImages: unsupported image format: " + url);
    const shrunk = await shrinkImage(bytes, meta);
    if (shrunk) {
      bytes = shrunk.bytes;
      meta = shrunk;
    }
    return {
      fileName,
      url,
      bytes,
      width: meta.width,
      height: meta.height,
      contentType: meta.contentType,
      extension: meta.extension,
    };
  }

  async function load(houses, options) {
    const opts = options || {};
    const root = normalizeRoot(opts.root);
    const random = typeof opts.random === "function" ? opts.random : Math.random;
    const manifest = await loadManifest(root);

    return Promise.all(
      (houses || []).map(async (house) => {
        const color = String(house.color || "").trim().toLowerCase();
        if (!color) throw new Error("HouseImages: missing colour for house " + house.name);
        const files = manifest[color];
        if (!Array.isArray(files) || files.length === 0) {
          throw new Error("HouseImages: no image found for house colour " + color);
        }
        const fileName = chooseFile(files, random);
        const url = root + "/" + encodeURIComponent(color) + "/" + encodeURIComponent(fileName);
        return Object.assign({}, house, { image: await loadImage(url, fileName) });
      })
    );
  }

  global.HouseImages = { load };
})(typeof window !== "undefined" ? window : globalThis);
