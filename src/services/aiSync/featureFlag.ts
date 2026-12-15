/**
 * Phase AI-2.1 Feature Flag: mặc định TẮT hoàn toàn trên UI và production.
 * Chỉ dùng qua dependency injection / test harness trong chế độ synthetic local.
 */
export const AI_CLOUD_WORKSPACE_ENABLED = false as const
