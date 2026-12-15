# MyLife AI Gateway — Phase AI-1 (Local Synthetic Sandbox)

> **CHẾ ĐỘ THỬ NGHIỆM CỤC BỘ (0 VND · SYNTHETIC ONLY)**  
> Không tạo Cloudflare resource thật, không bật billing, không gửi dữ liệu Local Vault thật.

## 1. Cấu trúc

- `wrangler.jsonc` — Cấu hình Wrangler chạy cục bộ (`AI_DATA_MODE=synthetic_only`, `AI_PROVIDER_MODE=mock`).
- `migrations/0001_ai_gateway_init.sql` — Schema Cloudflare D1 local (11 bảng).
- `src/index.ts` — Gateway endpoints (`/health`, `/v1/devices/*`, `/v1/auth/session`, `/v1/synthetic/context`, `/v1/jobs`, `/v1/usage/summary`).
- `src/auth/deviceAuth.ts` — ECDSA P-256 non-extractable keypair, pairing code một lần, short-lived JWT, Proof-of-Possession signature, timestamp + nonce chống replay, revocation.
- `src/crypto/envelopeCrypto.ts` — HKDF-SHA-256 + AES-256-GCM + AAD (`userId|table|recordId|keyVersion`) + key rotation.
- `src/cost/costGovernor.ts` — Fail-closed Cost Governor (`50.000 VND/tháng` hard cap, `45.000 VND` internal stop, Paid API locked).
- `src/providers/` — `AiProvider` interface, `MockAiProvider` (mặc định), `GeminiFreeSyntheticProvider` (tùy chọn synthetic).

## 2. Chạy kiểm thử cục bộ

```powershell
cd D:\MyLife\ai-gateway
npm.cmd install
npx.cmd tsc --noEmit
npm.cmd test
```

## 3. Áp dụng / Reset D1 local

```powershell
cd D:\MyLife\ai-gateway
npm.cmd run d1:migrate:local
npm.cmd run d1:reset:local
```

## 4. Chạy local Wrangler dev server (tùy chọn)

1. Copy `.dev.vars.example` thành `.dev.vars` (không bao giờ commit `.dev.vars`).
2. Chạy `npm.cmd run dev:local` (chỉ lắng nghe cục bộ bằng Miniflare).
