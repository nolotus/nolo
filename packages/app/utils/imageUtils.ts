// 文件路径: utils/imageUtils.ts
// 浏览器端零依赖图片压缩（createImageBitmap + OffscreenCanvas/Canvas），
// 不引入第三方压缩库，避免首屏或按需 chunk 体积膨胀。
//
// 与压缩无关的纯 data-URL 工具（dataURLtoFile / waitForFileReady 及其私有
// helper）已下沉到 core/file/dataUrl.ts；这里保留同名 re-export，既有调用方 API 与语义不变。

import { dataURLtoFile } from "core/file/dataUrl";
export { dataURLtoFile, waitForFileReady } from "core/file/dataUrl";
export type { WaitForFileReadyOptions } from "core/file/dataUrl";

/**
 * 前端图片压缩配置（只包含我们实际用到的字段）。
 * 可以按需扩展字段。
 */
export interface ImageCompressionOptions {
  maxSizeMB?: number;
  maxWidthOrHeight?: number;
  useWebWorker?: boolean;
  initialQuality?: number;
  alwaysKeepResolution?: boolean;
}

/**
 * 默认压缩参数：
 * - 体积控制在 ~1.5MB 内
 * - 最长边 1400 像素
 * - 初始质量 0.9（画质较高）
 */
const DEFAULT_COMPRESSION_OPTIONS: Required<
  Pick<
    ImageCompressionOptions,
    "maxSizeMB" | "maxWidthOrHeight" | "useWebWorker" | "initialQuality"
  >
> = {
  maxSizeMB: 1.5,
  maxWidthOrHeight: 1400,
  useWebWorker: true,
  initialQuality: 0.9,
};

const BYTES_PER_MB = 1024 * 1024;
const MIN_QUALITY = 0.45;
const QUALITY_STEP = 0.12;
const MAX_ENCODE_ATTEMPTS = 5;

const toMegabytes = (bytes: number): number => bytes / BYTES_PER_MB;

const normalizeCompressedFile = (sourceFile: File, compressed: Blob | File): File => {
  if (compressed instanceof File) {
    return compressed;
  }

  return new File([compressed], sourceFile.name, {
    type: compressed.type || sourceFile.type || "application/octet-stream",
    lastModified: sourceFile.lastModified || Date.now(),
  });
};

const readBlobAsDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("FileReader did not produce a data URL string"));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(blob);
  });

const encodeCanvasBlob = async (
  source: ImageBitmap,
  width: number,
  height: number,
  mimeType: string,
  quality: number
): Promise<Blob | null> => {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    return await canvas.convertToBlob({ type: mimeType, quality });
  }

  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), mimeType, quality)
    );
  }

  return null;
};

const compressWithNativeCanvas = async (
  imageFile: File,
  options: ImageCompressionOptions
): Promise<Blob | null> => {
  if (typeof createImageBitmap !== "function") {
    return null;
  }

  const bitmap = await createImageBitmap(imageFile);
  try {
    const maxDim =
      options.maxWidthOrHeight ?? DEFAULT_COMPRESSION_OPTIONS.maxWidthOrHeight;
    let width = bitmap.width;
    let height = bitmap.height;

    if (!options.alwaysKeepResolution && maxDim > 0 && Math.max(width, height) > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }

    const targetBytes =
      (options.maxSizeMB ?? DEFAULT_COMPRESSION_OPTIONS.maxSizeMB) * BYTES_PER_MB;
    const preferredType =
      imageFile.type === "image/jpeg" || imageFile.type === "image/webp"
        ? imageFile.type
        : "image/webp";

    let quality = Math.min(
      1,
      Math.max(MIN_QUALITY, options.initialQuality ?? DEFAULT_COMPRESSION_OPTIONS.initialQuality)
    );
    let bestBlob: Blob | null = null;

    for (let attempt = 0; attempt < MAX_ENCODE_ATTEMPTS; attempt += 1) {
      let blob = await encodeCanvasBlob(bitmap, width, height, preferredType, quality);
      if ((!blob || (preferredType === "image/webp" && blob.type === "image/png")) && preferredType !== "image/jpeg") {
        blob = await encodeCanvasBlob(bitmap, width, height, "image/jpeg", quality);
      }
      if (!blob) break;
      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob;
      }
      if (blob.size <= targetBytes || quality <= MIN_QUALITY) {
        break;
      }
      quality = Math.max(MIN_QUALITY, Number((quality - QUALITY_STEP).toFixed(2)));
    }

    return bestBlob;
  } finally {
    bitmap.close();
  }
};

export async function compressImageFile(
  imageFile: File,
  options?: ImageCompressionOptions
): Promise<File> {
  const mergedOptions: ImageCompressionOptions = {
    ...DEFAULT_COMPRESSION_OPTIONS,
    ...options,
  };

  const originalSizeMB = toMegabytes(imageFile.size);
  const targetSizeMB =
    mergedOptions.maxSizeMB ?? DEFAULT_COMPRESSION_OPTIONS.maxSizeMB;

  console.log(
    `[imageUtils] compressImageFile: original size = ${originalSizeMB.toFixed(
      2
    )} MB`
  );

  if (originalSizeMB <= targetSizeMB) {
    console.log(
      "[imageUtils] compressImageFile: image already smaller than target, skip compression"
    );
    return imageFile;
  }

  try {
    const compressedBlob = await compressWithNativeCanvas(imageFile, mergedOptions);
    if (!compressedBlob) {
      return imageFile;
    }

    const compressedFile = normalizeCompressedFile(imageFile, compressedBlob);
    const compressedSizeMB = toMegabytes(compressedFile.size);

    console.log(
      `[imageUtils] compressImageFile: compressed size = ${compressedSizeMB.toFixed(
        2
      )} MB (target <= ${targetSizeMB.toFixed(2)} MB)`
    );

    if (compressedFile.size >= imageFile.size) {
      console.log(
        "[imageUtils] compressImageFile: compressed file is not smaller, return original"
      );
      return imageFile;
    }

    return compressedFile;
  } catch (error) {
    console.error(
      "[imageUtils] compressImageFile compress failed:",
      error
    );
    return imageFile;
  }
}

/**
 * 压缩一张 dataURL 图片（使用浏览器原生 Canvas 编码）。
 *
 * @param imageDataUrl 原始图片的 dataURL（Base64）
 * @param options 可选的压缩参数，会覆盖默认值
 * @returns 压缩后的 dataURL；如果压缩失败或不划算，会返回原始 dataURL
 */
export async function compressImage(
  imageDataUrl: string,
  options?: ImageCompressionOptions
): Promise<string> {
  const timestamp = Date.now();
  const filename = `image_${timestamp}.png`;

  const imageFile = dataURLtoFile(imageDataUrl, filename);

  if (!imageFile) {
    console.warn(
      "[imageUtils] compressImage: cannot convert data URL to File, return original"
    );
    return imageDataUrl;
  }

  try {
    const compressedFile = await compressImageFile(imageFile, options);
    if (compressedFile === imageFile) {
      console.log(
        "[imageUtils] compressImage: file-based compression kept original image"
      );
      return imageDataUrl;
    }

    return await readBlobAsDataUrl(compressedFile);
  } catch (error) {
    console.error(
      "[imageUtils] compressImage failed:",
      error
    );
    return imageDataUrl;
  }
}
