/**
 * MyLife – Personal OS | Binary, UTF-8 & Base64 Encoding Utilities (Milestone 0.2)
 *
 * Lưu ý kỹ thuật về bộ nhớ:
 * Hàm wipeBuffer() và wipeArrayBuffer() ghi đè vùng nhớ nhị phân bằng 0 để rút ngắn
 * thời gian tồn tại của các bộ đệm nhạy cảm trong RAM. Đây là biện pháp giảm thiểu rủi ro,
 * không thể xóa các chuỗi bất biến (immutable string) của JavaScript và không bảo đảm
 * xóa tuyệt đối mọi bản sao nội bộ do trình duyệt/Garbage Collector quản lý.
 */

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/

/**
 * Ghi đè toàn bộ phần tử của Uint8Array bằng 0.
 * Chỉ rút ngắn vòng đời của buffer nhị phân, không bảo đảm xóa tuyệt đối bộ nhớ runtime.
 */
export function wipeBuffer(buffer: Uint8Array | null | undefined): void {
  if (buffer instanceof Uint8Array && buffer.byteLength > 0) {
    buffer.fill(0)
  }
}

/**
 * Ghi đè toàn bộ byte bên trong một ArrayBuffer bằng 0.
 */
export function wipeArrayBuffer(buffer: ArrayBuffer | null | undefined): void {
  if (buffer instanceof ArrayBuffer && buffer.byteLength > 0) {
    new Uint8Array(buffer).fill(0)
  }
}

/**
 * Sao chép an toàn dữ liệu từ Uint8Array sang một ArrayBuffer độc lập mới.
 * Không giả định Uint8Array.buffer luôn là ArrayBuffer riêng hoặc có byteOffset = 0.
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Đầu vào phải là một Uint8Array hợp lệ.')
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/**
 * Chuyển đổi một ArrayBuffer sang một Uint8Array độc lập mới.
 */
export function fromArrayBuffer(buffer: ArrayBuffer): Uint8Array {
  if (!(buffer instanceof ArrayBuffer)) {
    throw new TypeError('Đầu vào phải là một ArrayBuffer hợp lệ.')
  }
  const copy = new Uint8Array(buffer.byteLength)
  copy.set(new Uint8Array(buffer))
  return copy
}

/**
 * Chuyển đổi chuỗi UTF-8 sang Uint8Array.
 */
export function utf8ToBytes(text: string): Uint8Array {
  if (typeof text !== 'string') {
    throw new TypeError('Đầu vào chuyển đổi UTF-8 phải là kiểu chuỗi (string).')
  }
  return new TextEncoder().encode(text)
}

/**
 * Chuyển đổi Uint8Array sang chuỗi UTF-8.
 * Từ chối và báo lỗi nếu dãy byte không phải UTF-8 hợp lệ.
 */
export function bytesToUtf8(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Đầu vào giải mã UTF-8 phải là một Uint8Array.')
  }
  let isolatedBuffer: ArrayBuffer | null = null
  try {
    isolatedBuffer = toArrayBuffer(bytes)
    return new TextDecoder('utf-8', { fatal: true }).decode(isolatedBuffer)
  } catch {
    throw new Error('Dãy byte không phải là dữ liệu UTF-8 hợp lệ.')
  } finally {
    wipeArrayBuffer(isolatedBuffer)
  }
}

/**
 * Chuyển đổi Uint8Array sang chuỗi Base64 chuẩn.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Đầu vào mã hóa Base64 phải là một Uint8Array.')
  }
  if (bytes.byteLength === 0) {
    return ''
  }

  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength))
    let binaryChunk = ''
    for (let j = 0; j < slice.byteLength; j += 1) {
      binaryChunk += String.fromCharCode(slice[j])
    }
    chunks.push(binaryChunk)
  }

  return window.btoa(chunks.join(''))
}

/**
 * Chuyển đổi chuỗi Base64 chuẩn sang Uint8Array.
 * Kiểm tra nghiêm ngặt độ dài, ký tự hợp lệ và tính chuẩn tắc của các bit đệm (padding bits).
 */
export function base64ToBytes(base64: string): Uint8Array {
  if (typeof base64 !== 'string') {
    throw new TypeError('Đầu vào giải mã Base64 phải là kiểu chuỗi (string).')
  }

  const trimmed = base64.trim()
  if (trimmed.length === 0 || trimmed !== base64) {
    throw new Error('Chuỗi Base64 rỗng hoặc chứa khoảng trắng không hợp lệ.')
  }

  if (base64.length % 4 !== 0 || !BASE64_REGEX.test(base64)) {
    throw new Error('Chuỗi Base64 sai định dạng hoặc chứa ký tự không hợp lệ.')
  }

  let binaryString: string
  try {
    binaryString = window.atob(base64)
  } catch {
    throw new Error('Không thể giải mã chuỗi Base64 không hợp lệ.')
  }

  let output: Uint8Array | null = null
  try {
    output = new Uint8Array(binaryString.length)
    for (let i = 0; i < binaryString.length; i += 1) {
      output[i] = binaryString.charCodeAt(i)
    }

    // Đối chiếu ngược để phát hiện các chuỗi Base64 bị biến đổi ở các bit đệm dư
    if (bytesToBase64(output) !== base64) {
      throw new Error('Chuỗi Base64 không chuẩn tắc hoặc đã bị sửa đổi.')
    }

    const validOutput = output
    output = null
    return validOutput
  } finally {
    wipeBuffer(output)
  }
}

