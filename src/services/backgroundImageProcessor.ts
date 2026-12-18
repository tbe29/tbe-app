/**
 * MyLife – Personal OS | Local Wallpaper Image Processor
 *
 * Nén và tối ưu ảnh nền tự chọn ngay trên trình duyệt bằng HTML5 Canvas:
 * - Chấp nhận JPEG / PNG / WebP tối đa 15 MB.
 * - Thu gọn về tối đa 1440px (sắc nét cho màn hình Retina iPhone).
 * - Nén WebP/JPEG gọn nhẹ dưới 550 KB để lưu cục bộ ổn định trên iOS Safari.
 * - Không gửi ảnh đi bất kỳ máy chủ nào.
 */

import { isValidWallpaperDataUrl } from './backgroundPreferences'

const MAX_SOURCE_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_SOURCE_PIXELS = 80_000_000
const MAX_WALLPAPER_DIMENSION = 1440
const TARGET_OUTPUT_BYTES = 550_000

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

export interface PreparedWallpaperImage {
  dataUrl: string
  width: number
  height: number
  byteSize: number
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality)
  })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Không thể đọc dữ liệu ảnh đã nén.'))
    reader.onerror = () => reject(new Error('Không thể đọc dữ liệu ảnh đã nén.'))
    reader.readAsDataURL(blob)
  })
}

export async function prepareWallpaperImage(
  file: File
): Promise<PreparedWallpaperImage> {
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error('Ảnh gốc quá lớn. Hãy chọn ảnh nhỏ hơn 15 MB.')
  }
  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    throw new Error('Hãy chọn ảnh định dạng JPEG, PNG hoặc WebP.')
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('Không thể mở tệp ảnh đã chọn.'))
      element.src = objectUrl
    })

    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > MAX_SOURCE_PIXELS) {
      throw new Error('Kích thước ảnh không được hỗ trợ.')
    }

    const scale = Math.min(1, MAX_WALLPAPER_DIMENSION / Math.max(width, height))
    const targetWidth = Math.max(1, Math.round(width * scale))
    const targetHeight = Math.max(1, Math.round(height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = targetWidth
    canvas.height = targetHeight
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Trình duyệt hiện không hỗ trợ xử lý ảnh.')
    }
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, targetWidth, targetHeight)

    const attempts: Array<{ mime: string; quality: number }> = [
      { mime: 'image/webp', quality: 0.84 },
      { mime: 'image/webp', quality: 0.72 },
      { mime: 'image/jpeg', quality: 0.84 },
      { mime: 'image/jpeg', quality: 0.72 },
      { mime: 'image/jpeg', quality: 0.6 },
    ]

    let bestBlob: Blob | null = null
    for (const attempt of attempts) {
      const candidate = await canvasToBlob(canvas, attempt.mime, attempt.quality)
      if (!candidate) continue
      if (
        candidate.type !== 'image/webp' &&
        candidate.type !== 'image/jpeg' &&
        candidate.type !== 'image/png'
      ) {
        continue
      }
      if (!bestBlob || candidate.size < bestBlob.size) {
        bestBlob = candidate
      }
      if (candidate.size <= TARGET_OUTPUT_BYTES) {
        bestBlob = candidate
        break
      }
    }

    if (!bestBlob) {
      throw new Error('Không thể nén ảnh nền trên trình duyệt này.')
    }

    const dataUrl = await blobToDataUrl(bestBlob)
    if (!isValidWallpaperDataUrl(dataUrl)) {
      throw new Error('Ảnh sau khi nén vẫn vượt giới hạn lưu trữ. Hãy chọn ảnh nhẹ hơn.')
    }

    return {
      dataUrl,
      width: targetWidth,
      height: targetHeight,
      byteSize: bestBlob.size,
    }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
