import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useCalendarSession } from '../../app/CalendarSessionContext'
import { useVault } from '../../app/vaultContextInstance'
import {
  getAiHubControlSummary,
  runLocalAiChatTurn,
  subscribeAiControlState,
  type AiChatActionLink,
} from '../../services/ai'
import type { SettingsModuleId } from '../settings/settingsConstants'

interface ChatMessageItem {
  id: string
  role: 'user' | 'assistant'
  headline?: string
  lines: string[]
  blocked?: boolean
  actionLinks?: AiChatActionLink[]
}

const QUICK_PROMPTS: ReadonlyArray<{ label: string; prompt: string }> = [
  { label: '📅 Kế hoạch hôm nay', prompt: 'Lập kế hoạch hôm nay' },
  { label: '📊 Tiến độ RPG', prompt: 'Đánh giá tiến độ RPG và điểm mạnh' },
  { label: '📚 Quest Học tập', prompt: 'Đề xuất 1 Quest học tập phù hợp' },
  { label: '♟️ Quest TFT', prompt: 'Đề xuất 1 Quest luyện TFT' },
]

export function FloatingAiChatWidget({
  onOpenModule,
}: {
  onOpenModule: (moduleId: SettingsModuleId) => void
}) {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const calendarSession = useCalendarSession()

  const [isOpen, setIsOpen] = useState(false)
  const [input, setInput] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [controlSummary, setControlSummary] = useState(() => getAiHubControlSummary())
  const [messages, setMessages] = useState<ChatMessageItem[]>([
    {
      id: 'welcome',
      role: 'assistant',
      headline: 'Trợ lý AI MyLife (Cục bộ · 0₫)',
      lines: [
        'Hỏi nhanh về kế hoạch hôm nay, tiến độ RPG hoặc tạo đề xuất Quest Học tập / TFT (chờ bạn duyệt).',
        'Tài chính & Nhật ký luôn được khóa tuyệt đối khỏi AI.',
      ],
    },
  ])

  const listEndRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    return subscribeAiControlState(() => setControlSummary(getAiHubControlSummary()))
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

    const userMsg: ChatMessageItem = {
      id: `u_${Date.now().toString(36)}`,
      role: 'user',
      lines: [trimmed],
    }
    setMessages((prev) => [...prev.slice(-18), userMsg])
    setInput('')
    setIsSending(true)

    try {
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
          headline: reply.headline,
          lines: reply.lines,
          blocked: reply.blocked,
          actionLinks: reply.actionLinks,
        },
      ])
    } catch (err) {
      setMessages((prev) => [
        ...prev.slice(-18),
        {
          id: `err_${Date.now().toString(36)}`,
          role: 'assistant',
          headline: 'Không thể xử lý yêu cầu',
          lines: [
            err instanceof Error
              ? err.message
              : 'Đã xảy ra lỗi khi chạy trợ lý cục bộ.',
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

  return (
    <div className="ai-chat-floating-root">
      {isOpen && (
        <section
          className="ai-chat-drawer"
          role="dialog"
          aria-modal="false"
          aria-label="Trợ lý AI MyLife"
        >
          <header className="ai-chat-header">
            <div className="ai-chat-header-title">
              <strong>✦ Trợ lý AI</strong>
              <span
                className={
                  isEmergencyStopped
                    ? 'ai-chat-status-pill ai-chat-status-stopped'
                    : 'ai-chat-status-pill'
                }
              >
                {isEmergencyStopped ? 'Emergency Stop' : 'Cục bộ · 0₫'}
              </span>
            </div>
            <button
              type="button"
              className="ai-chat-close-btn"
              onClick={() => setIsOpen(false)}
              aria-label="Đóng cửa sổ Trợ lý AI"
            >
              ×
            </button>
          </header>

          <div className="ai-chat-quick-row" role="group" aria-label="Gợi ý nhanh">
            {QUICK_PROMPTS.map((item) => (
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
            <div ref={listEndRef} />
          </div>

          <form className="ai-chat-input-bar" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="form-input ai-chat-input"
              maxLength={240}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Hỏi kế hoạch, RPG, Học tập hoặc TFT…"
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
        aria-label={isOpen ? 'Thu gọn Trợ lý AI' : 'Mở Trợ lý AI cục bộ'}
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
        <span aria-hidden="true">{isOpen ? '×' : '✦'}</span>
        <span className="ai-chat-fab-label">{isOpen ? 'Đóng' : 'AI'}</span>
      </button>
    </div>
  )
}
