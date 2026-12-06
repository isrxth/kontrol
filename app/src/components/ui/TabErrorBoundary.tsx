import { Component, type ErrorInfo, type ReactNode } from 'react';
import { GlassPanel } from '@/components/glassyui/glass-panel';
import { GlassButton } from '@/components/glassyui/glass-button';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface TabErrorBoundaryProps {
  /** Changing this value clears the error (e.g. the active tab id). */
  resetKey?: string;
  children: ReactNode;
}

interface TabErrorBoundaryState {
  error: Error | null;
  resetKey?: string;
}

/**
 * Catches render crashes in a tab so a single bad component can never leave the
 * app on a blank screen. The panel shows the message and a retry button.
 */
export class TabErrorBoundary extends Component<TabErrorBoundaryProps, TabErrorBoundaryState> {
  state: TabErrorBoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<TabErrorBoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: TabErrorBoundaryProps,
    state: TabErrorBoundaryState,
  ): Partial<TabErrorBoundaryState> | null {
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Tab render failed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <GlassPanel className="p-10 text-center border-rose-500/30 bg-slate-900/40">
        <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/15 text-rose-300">
          <AlertTriangle size={20} />
        </div>
        <h3 className="text-lg font-bold text-white">This tab hit an error</h3>
        <p className="mt-1 text-xs text-rose-300 break-words">{this.state.error.message}</p>
        <div className="mt-5 flex justify-center">
          <GlassButton size="sm" onClick={() => this.setState({ error: null })}>
            <RefreshCw size={13} className="mr-1.5" /> Try again
          </GlassButton>
        </div>
      </GlassPanel>
    );
  }
}
