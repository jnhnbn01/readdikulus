import { Component, type ReactNode } from 'react'
import { t } from './i18n'

/**
 * Keeps an error inside the view it happened in: the tabs, the sidebar and the other papers stay
 * usable. A new `resetKey` (another tab, another view) tries again.
 */
export class ViewBoundary extends Component<{ resetKey: string; children: ReactNode }, { error: string | null }> {
  override state: { error: string | null } = { error: null }

  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) }
  }

  override componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error !== null) this.setState({ error: null })
  }

  override render() {
    if (this.state.error === null) return this.props.children
    return (
      <div className="view-error" role="alert">
        <h2>{t("This view couldn't be shown")}</h2>
        <p>{this.state.error}</p>
        <button type="button" onClick={() => this.setState({ error: null })}>
          {t('Try again')}
        </button>
      </div>
    )
  }
}
