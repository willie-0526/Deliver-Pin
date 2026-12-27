import React from 'react';
import { MessageSquareWarning, RotateCcw } from 'lucide-react';
import { BRAND } from '../core/branding';
import { generateErrorCode, sanitizeDiagnosticText } from '../core/errorReporting';
import { DeliverPinIcon } from './BrandMark';
import { SupportReportModal } from './SupportReportModal';

interface State {
  hasError: boolean;
  errorCode: string;
  sanitizedDetail: string;
  reportOpen: boolean;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, errorCode: '', sanitizedDetail: '', reportOpen: false };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorCode: generateErrorCode(),
      sanitizedDetail: sanitizeDiagnosticText(error?.message || 'Unexpected screen error'),
      reportOpen: false,
    };
  }

  componentDidCatch(error: Error) {
    console.error('DeliverPin UI ErrorBoundary:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-[100dvh] overflow-y-auto overscroll-contain flex items-center justify-center dp-atmosphere p-6">
          <div className="max-w-md w-full dp-glass-prominent rounded-[28px] p-7 text-center space-y-4">
            <div className="mx-auto flex justify-center">
              <DeliverPinIcon size={58} rounded elevated alt={BRAND.name} />
            </div>
            <div>
              <h1 className="text-lg font-bold text-[#0A1C3F]">Something unexpected happened</h1>
              <p className="mt-2 text-sm text-slate-600">
                Your saved records remain safe on this device. You can reload DeliverPin or save a problem report with the reference code below.
              </p>
            </div>
            <div className="rounded-2xl bg-white/75 border border-slate-200 px-4 py-2.5 flex items-center justify-between text-xs">
              <span className="text-slate-600 font-medium">Reference code</span>
              <span className="font-mono font-bold text-[#0A1C3F]">{this.state.errorCode}</span>
            </div>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-full dp-glass-orange-cta text-sm font-bold"
              >
                <RotateCcw className="w-4 h-4" />
                Reload DeliverPin
              </button>
              <button
                type="button"
                onClick={() => this.setState({ reportOpen: true })}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-full dp-glass-control text-sm font-semibold text-[#0A1C3F]"
              >
                <MessageSquareWarning className="w-4 h-4" />
                Report a Problem
              </button>
            </div>
          </div>

          <SupportReportModal
            open={this.state.reportOpen}
            onClose={() => this.setState({ reportOpen: false })}
            initialErrorCode={this.state.errorCode}
            initialCategory="bug"
            initialScreen="error_boundary"
            initialDescription={`Screen encountered an error (${this.state.errorCode}).`}
          />
        </div>
      );
    }
    return this.props.children;
  }
}
