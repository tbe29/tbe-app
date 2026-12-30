import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useCalendarSession } from '../../app/CalendarSessionContext'
import { useVault } from '../../app/vaultContextInstance'
import {
  AiThinkingShimmer,
  AiVoiceOrbMark,
} from '../../components/LucianMotionPrimitives'
import { UiIcon } from '../../components/TftVisualIcons'
import {
  askGeminiZeroContextViaProxy,
  getAiHubControlSummary,
  readGeminiProxyConfig,
  runLocalAiChatTurn,
  subscribeAiControlState,
  subscribeGeminiProxyConfig,
  type AiChatActionLink,
  type GeminiZeroContextTurn,
} from '../../services/ai'
import type { SettingsModuleId } from '../settings/settingsConstants'

type ChatMode = 'local' | 'gemini'

interface ChatMessageItem {
  id: string
  role: 'user' | 'assistant'
  mode: ChatMode
  headline?: string
  lines: string[]
  blocked?: boolean
  actionLinks?: AiChatActionLink[]
}

const LOCAL_QUICK_PROMPTS: ReadonlyArray<{ label: string; prompt: string }> = [
  { label: 'Kế hoạch hôm nay', prompt: 'Lập kế hoạch hôm nay' },
  { label: 'Tiến độ RPG', prompt: 'Đánh giá tiến độ RPG và điểm mạnh' },
  { label: 'Quest Học tập', prompt: 'Đề xuất 1 Quest học tập phù hợp' },
  { label: 'Quest TFT', prompt: 'Đề xuất 1 Quest luyện TFT' },
]

const GEMINI_QUICK_PROMPTS: ReadonlyArray<{ label: string; prompt: string }> = [
  { label: 'Mẹo Eco TFT', prompt: 'Tóm tắt 3 nguyên tắc giữ lợi tức Eco chuẩn ở Stage 2-3 trong TFT.' },
  { label: 'Phương pháp Active Recall', prompt: 'Giải thích ngắn cách áp dụng Active Recall trong 15 phút học bài.' },
  { label: 'Sửa câu tiếng Anh', prompt: 'Hãy cho mình 3 mẹo viết tiếng Anh ngắn gọn, tự nhiên hơn.' },
]

export function FloatingAiChatWidget({
  onOpenModule,
}: {
  onOpenModule: (moduleId: SettingsModuleId) => void
}) {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const calendarSession = useCalendarSession()

  const [isOpen, setIsOpen] = useState(false)
  const [chatMode, setChatMode] = useState<ChatMode>('local')
  const [input, setInput] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [controlSummary, setControlSummary] = useState(() => getAiHubControlSummary())
  const [proxyConfig, setProxyConfig] = useState(() => readGeminiProxyConfig())
  const [messages, setMessages] = useState<ChatMessageItem[]>([
    {
      id: 'welcome',
      role: 'assistant',
      mode: 'local',
      headline: 'Trợ lý AI tbe (Cục bộ · 0₫)',
      lines: [
        'Chế độ Cục bộ đọc Vault offline (kế hoạch, RPG, Quest).',
        'Chuyển sang Gemini (0-Context) để hỏi đáp kiến thức tự do qua Worker Proxy — không gửi dữ liệu Vault.',
      ],
    },
  ])

  const listEndRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const unsubControl = subscribeAiControlState(() =>
      setControlSummary(getAiHubControlSummary())
    )
    const unsubProxy = subscribeGeminiProxyConfig(() =>
      setProxyConfig(readGeminiProxyConfig())
    )
    return () => {
      unsubControl()
      unsubProxy()
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, isOpen])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen])

  const sendPrompt = async (rawPrompt: string) => {
    const trimmed = rawPrompt.trim()
    if (!trimmed || isSending || !vaultKey) return
    const generation = vaultMeta?.activeGeneration
    if (typeof generation !== 'number') return

    const activeMode = chatMode
    const userMsg: ChatMessageItem = {
      id: `u_${Date.now().toString(36)}`,
      role: 'user',
      mode: activeMode,
      lines: [trimmed],
    }

    // Build zero-context conversation turns strictly from prior Gemini-mode turns
    const geminiHistory: GeminiZeroContextTurn[] =
      activeMode === 'gemini'
        ? messages
            .filter((m) => m.mode === 'gemini' && !m.blocked)
            .slice(-6)
            .map((m) => ({
              role: m.role === 'user' ? 'user' : 'model',
              text: m.lines.join('\n'),
            }))
        : []

    setMessages((prev) => [...prev.slice(-18), userMsg])
    setInput('')
    setIsSending(true)

    try {
      if (activeMode === 'gemini') {
        const reply = await askGeminiZeroContextViaProxy({
          prompt: trimmed,
          history: geminiHistory,
          configOverride: proxyConfig,
        })
        const actionLinks: AiChatActionLink[] = reply.needsProxyConfig
          ? [{ label: 'Cấu hình Proxy trong Trung tâm AI →', moduleId: 'ai-center' }]
          : []
        setMessages((prev) => [
          ...prev.slice(-18),
          {
            id: `gem_${Date.now().toString(36)}`,
            role: 'assistant',
            mode: 'gemini',
            headline: reply.headline,
            lines: reply.lines,
            blocked: reply.blocked,
            actionLinks,
          },
        ])
      } else {
        const reply = await runLocalAiChatTurn({
          prompt: trimmed,
          vaultKey,
          repository,
          expectedGeneration: generation,
          calendarSessionStatus: calendarSession.status,
          calendarEvents: calendarSession.events,
          calendarLastSyncedAt: calendarSession.lastSyncedAt,
        })
        if (reply.stagedProposalId) {
          await refreshVaultState().catch(() => {})
        }
        setMessages((prev) => [
          ...prev.slice(-18),
          {
            id: reply.id,
            role: 'assistant',
            mode: 'local',
            headline: reply.headline,
            lines: reply.lines,
            blocked: reply.blocked,
            actionLinks: reply.actionLinks,
          },
        ])
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev.slice(-18),
        {
          id: `err_${Date.now().toString(36)}`,
          role: 'assistant',
          mode: activeMode,
          headline: 'Không thể xử lý yêu cầu',
          lines: [
            err instanceof Error
              ? err.message
              : 'Đã xảy ra lỗi khi chạy trợ lý AI.',
          ],
          blocked: true,
        },
      ])
    } finally {
      setIsSending(false)
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void sendPrompt(input)
  }

  const isEmergencyStopped = controlSummary.costSummary.emergencyStop
  const isProxyConfigured = Boolean(proxyConfig.proxyBaseUrl)
  const quickPrompts = chatMode === 'gemini' ? GEMINI_QUICK_PROMPTS : LOCAL_QUICK_PROMPTS

  return (
    <div className="ai-chat-floating-root">
      {isOpen && (
        <section
          className="ai-chat-drawer"
          role="dialog"
          aria-modal="false"
          aria-label="Trợ lý AI tbe"
        >
          <header className="ai-chat-header">
            <div className="ai-chat-header-title">
              <strong>
                <UiIcon name="sparkles" size={15} /> Trợ lý AI
              </strong>
              <span
                className={
                  isEmergencyStopped
                    ? 'ai-chat-status-pill ai-chat-status-stopped'
                    : chatMode === 'gemini'
                      ? 'ai-chat-status-pill ai-chat-status-gemini'
                      : 'ai-chat-status-pill'
                }
              >
                {isEmergencyStopped
                  ? 'Emergency Stop'
                  : chatMode === 'gemini'
                    ? 'Zero-Context'
                    : 'Cục bộ · 0₫'}
              </span>
            </div>
            <button
              type="button"
              className="ai-chat-close-btn"
              onClick={() => setIsOpen(false)}
              aria-label="Đóng cửa sổ Trợ lý AI"
            >
              <UiIcon name="close" size={17} />
            </button>
          </header>

          {/* 2-Mode Switch: Local Offline Vault vs Gemini Zero-Context Proxy */}
          <div
            className="ai-chat-mode-switch"
            role="tablist"
            aria-label="Chọn chế độ Trợ lý AI"
          >
            <button
              type="button"
              role="tab"
              aria-selected={chatMode === 'local'}
              className={
                chatMode === 'local'
                  ? 'ai-chat-mode-btn ai-chat-mode-btn-active'
                  : 'ai-chat-mode-btn'
              }
              onClick={() => setChatMode('local')}
              disabled={isSending}
            >
              Cục bộ (0₫)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={chatMode === 'gemini'}
              className={
                chatMode === 'gemini'
                  ? 'ai-chat-mode-btn ai-chat-mode-btn-active ai-chat-mode-btn-gemini'
                  : 'ai-chat-mode-btn'
              }
              onClick={() => setChatMode('gemini')}
              disabled={isSending}
            >
              Gemini (0-Context)
            </button>
          </div>

          {chatMode === 'gemini' && (
            <div className="ai-chat-privacy-strip">
              <span>
                {isProxyConfigured
                  ? `Qua Proxy (${proxyConfig.model}) · Không gửi dữ liệu Vault`
                  : 'Chưa gắn URL Worker Proxy — không gửi dữ liệu Vault'}
              </span>
              {!isProxyConfigured && (
                <button
                  type="button"
                  className="ai-chat-config-link"
                  onClick={() => {
                    onOpenModule('ai-center')
                    setIsOpen(false)
                  }}
                >
                  Cấu hình →
                </button>
              )}
            </div>
          )}

          <div className="ai-chat-quick-row" role="group" aria-label="Gợi ý nhanh">
            {quickPrompts.map((item) => (
              <button
                key={item.label}
                type="button"
                className="ai-chat-quick-chip"
                onClick={() => void sendPrompt(item.prompt)}
                disabled={isSending}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="ai-chat-messages" aria-live="polite">
            {messages.map((msg) => (
              <article
                key={msg.id}
                className={`ai-chat-bubble ai-chat-bubble-${msg.role}${msg.blocked ? ' ai-chat-bubble-blocked' : ''}`}
              >
                {msg.headline && (
                  <strong className="ai-chat-bubble-headline">{msg.headline}</strong>
                )}
                {msg.lines.map((line, index) => (
                  <p key={`${msg.id}_${index}`} className="ai-chat-bubble-line">
                    {line}
                  </p>
                ))}
                {msg.actionLinks && msg.actionLinks.length > 0 && (
                  <div className="ai-chat-link-row">
                    {msg.actionLinks.map((link) => (
                      <button
                        key={link.label}
                        type="button"
                        className="ai-chat-deep-link"
                        onClick={() => {
                          onOpenModule(link.moduleId)
                          setIsOpen(false)
                        }}
                      >
                        {link.label}
                      </button>
                    ))}
                  </div>
                )}
              </article>
            ))}
            {isSending && (
              <AiThinkingShimmer
                label={
                  chatMode === 'gemini'
                    ? 'Gemini đang suy nghĩ…'
                    : 'Đang phân tích…'
                }
              />
            )}
            <div ref={listEndRef} />
          </div>

          <form className="ai-chat-input-bar" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="form-input ai-chat-input"
              maxLength={chatMode === 'gemini' ? 1200 : 240}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                chatMode === 'gemini'
                  ? 'Hỏi Gemini bất kỳ kiến thức nào (Zero-Context)…'
                  : 'Hỏi kế hoạch, RPG, Học tập hoặc TFT…'
              }
              aria-label="Nhập câu hỏi cho Trợ lý AI"
              disabled={isSending}
            />
            <button
              type="submit"
              className="selftest-action-btn ai-chat-send-btn"
              disabled={isSending || !input.trim()}
            >
              {isSending ? '…' : 'Gửi'}
            </button>
          </form>
        </section>
      )}

      <button
        type="button"
        className={`ai-chat-fab${isEmergencyStopped ? ' ai-chat-fab-stopped' : ''}`}
        aria-expanded={isOpen}
        aria-label={isOpen ? 'Thu gọn Trợ lý AI' : 'Mở Trợ lý AI'}
        onClick={() => {
          setIsOpen((prev) => {
            const next = !prev
            if (next) {
              window.requestAnimationFrame(() => inputRef.current?.focus())
            }
            return next
          })
        }}
      >
        {isOpen ? (
          <UiIcon name="close" size={17} />
        ) : (
          <AiVoiceOrbMark
            state={
              isEmergencyStopped
                ? 'stopped'
                : isSending
                  ? 'thinking'
                  : 'idle'
            }
          />
        )}
        <span className="ai-chat-fab-label">{isOpen ? 'Đóng' : 'AI'}</span>
      </button>
    </div>
  )
}
