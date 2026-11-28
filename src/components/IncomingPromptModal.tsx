import { MonitorSmartphone } from 'lucide-react';
import type { IncomingRequest } from '../types';

interface IncomingPromptModalProps {
  request: IncomingRequest;
  onAccept: () => void;
  onDecline: () => void;
}

export function IncomingPromptModal({
  request,
  onAccept,
  onDecline,
}: IncomingPromptModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="incoming-mirror-title"
    >
      <div className="w-full max-w-sm bg-white rounded-[20px] p-6 shadow-[0_20px_50px_rgba(15,23,42,0.22)]">
        <div className="flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-2xl bg-blue-50 text-[#3B82F6] flex items-center justify-center mb-4">
            <MonitorSmartphone className="w-7 h-7" strokeWidth={1.9} />
          </div>
          <h2 id="incoming-mirror-title" className="text-[19px] font-bold text-slate-900">
            Incoming Screen Share
          </h2>
          <p className="mt-2 text-[14px] text-[#64748B] leading-relaxed">
            <span className="font-semibold text-slate-900">{request.fromName}</span> wants to mirror their screen to this device.
          </p>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onDecline}
            className="min-h-[48px] px-4 rounded-2xl bg-[#F5F7FA] text-slate-700 text-[15px] font-semibold hover:bg-slate-200/80 active:scale-[0.98] transition-all whitespace-nowrap"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={onAccept}
            className="min-h-[48px] px-4 rounded-2xl bg-gradient-to-r from-[#3B82F6] to-[#6366F1] text-white text-[15px] font-semibold shadow-[0_6px_18px_rgba(59,130,246,0.3)] hover:opacity-95 active:scale-[0.98] transition-all whitespace-nowrap"
          >
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}
