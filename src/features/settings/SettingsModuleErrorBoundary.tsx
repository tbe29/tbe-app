import { Component, type ReactNode } from 'react'

export interface SettingsModuleErrorBoundaryProps {
  children: ReactNode
  onBack: () => void
  onRetry: () => void
}

interface SettingsModuleErrorBoundaryState {
  hasError: boolean
  errorMessage: string | null
}

/**
 * Isolates lazy Settings chunk load or module render failures so users can retry
 * or navigate back to Settings without crashing the entire Personal OS shell.
 */
export class SettingsModuleErrorBoundary extends Component<
  SettingsModuleErrorBoundaryProps,
  SettingsModuleErrorBoundaryState
> {
  state: SettingsModuleErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  }

  static getDerivedStateFromError(error: Error): SettingsModuleErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'Không thể tải phân hệ Cài đặt.',
    }
  }

  componentDidCatch(): void {
    // Contained gracefully in fallback UI; avoid noisy leakage to external logs.
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }
    return (
      <section className="surface-card" role="alert">
        <div className="vault-error-banner">
          <strong>Không thể mở mục này.</strong>{' '}
          <span>
            {this.state.errorMessage || 'Tài nguyên mô-đun tạm thời không khả dụng.'}
          </span>
        </div>
        <div className="selftest-button-row">
          <button
            type="button"
            className="selftest-action-btn"
            onClick={() => {
              this.setState({ hasError: false, errorMessage: null })
              this.props.onRetry()
            }}
          >
            Thử tải lại
          </button>
          <button
            type="button"
            className="theme-toggle-btn"
            onClick={this.props.onBack}
          >
            Quay về Cài đặt
          </button>
        </div>
      </section>
    )
  }
}
