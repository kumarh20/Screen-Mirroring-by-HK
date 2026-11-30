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
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-[#181D38]/45 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="incoming-mirror-title"
    >
      <div className="w-full max-w-sm rounded-[26px] bg-[#D8EEFF] p-3 shadow-[0_24px_56px_rgba(24,29,56,0.28)]">
        <div className="rounded-[20px] bg-white p-6">
          <div className="flex flex-col items-center text-center">
            <div className="w-14 h-14 rounded-2xl bg-[#E8F3FF] text-[#2864F5] flex items-center justify-center mb-4">
              <MonitorSmartphone className="w-7 h-7" strokeWidth={1.9} />
            </div>
            <h2 id="incoming-mirror-title" className="text-[19px] font-bold text-[#181D38]">
              Incoming Screen Share
            </h2>
            <p className="mt-2 text-[14px] text-[#64748B] leading-relaxed">
              <span className="font-semibold text-[#181D38]">{request.fromName}</span> wants to mirror their screen to this device.
            </p>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={onDecline}
              className="min-h-[48px] px-4 rounded-2xl bg-[#F4F7FF] text-[#181D38] text-[15px] font-semibold hover:bg-[#E7EEFF] active:scale-[0.98] transition-all whitespace-nowrap"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="min-h-[48px] px-4 rounded-2xl bg-gradient-to-br from-[#5CA4FF] to-[#2864F5] text-white text-[15px] font-semibold shadow-[0_8px_20px_rgba(40,100,245,0.3)] hover:opacity-95 active:scale-[0.98] transition-all whitespace-nowrap"
            >
              Accept
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
