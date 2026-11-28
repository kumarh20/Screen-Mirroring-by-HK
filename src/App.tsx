import { AlertCircle, Info, MonitorUp } from 'lucide-react';
import { ActiveMirrorView } from './components/ActiveMirrorView';
import { ConnectDeviceHeader } from './components/ConnectDeviceHeader';
import { DeviceDiscoveryCard } from './components/DeviceDiscoveryCard';
import { IncomingPromptModal } from './components/IncomingPromptModal';
import { useScreenMirror } from './hooks/useScreenMirror';

export default function App() {
  const {
    deviceName,
    platform,
    isConnected,
    isSearching,
    captureSupported,
    availableDevices,
    selectedDeviceId,
    setSelectedDeviceId,
    sessionState,
    activePeer,
    incomingRequest,
    errorMessage,
    setErrorMessage,
    statusNote,
    setStatusNote,
    localStream,
    remoteStream,
    refreshDevices,
    updateDeviceName,
    startShareScreen,
    stopMirroring,
    acceptIncoming,
    declineIncoming,
  } = useScreenMirror();

  return (
    <div className="min-h-dvh bg-[#F5F7FA] text-slate-900 flex flex-col">
      <main className="flex-1 w-full max-w-lg mx-auto px-4 pt-8 pb-8 sm:pt-12 sm:pb-12 flex flex-col justify-between gap-6">
        <div className="space-y-6">
          <ConnectDeviceHeader />

          {/* Inline browser limitation notice when getDisplayMedia is unavailable */}
          {!captureSupported && sessionState === 'idle' && (
            <div
              role="note"
              className="rounded-2xl bg-amber-50 border border-amber-200/80 px-4 py-3 flex items-start gap-3 text-[13px] text-amber-900"
            >
              <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                This mobile browser restricts outgoing web screen capture. You can still use this device to{' '}
                <span className="font-semibold">receive</span> a mirrored screen from another browser.
              </p>
            </div>
          )}

          {/* Error or status feedback banner */}
          {errorMessage && (
            <div
              role="alert"
              className="rounded-2xl bg-red-50 border border-red-200/80 px-4 py-3 flex items-start justify-between gap-3 text-[13px] text-red-900"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <p className="leading-relaxed">{errorMessage}</p>
              </div>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                className="text-red-700 font-semibold text-[12px] px-1.5 py-0.5 rounded hover:bg-red-100 shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {statusNote && !errorMessage && (
            <div
              role="status"
              className="rounded-2xl bg-blue-50 border border-blue-200/70 px-4 py-3 flex items-start justify-between gap-3 text-[13px] text-slate-800"
            >
              <p className="leading-relaxed">{statusNote}</p>
              <button
                type="button"
                onClick={() => setStatusNote(null)}
                className="text-[#3B82F6] font-semibold text-[12px] px-1.5 py-0.5 rounded hover:bg-blue-100 shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {sessionState === 'idle' ? (
            <DeviceDiscoveryCard
              myDeviceName={deviceName}
              myPlatform={platform}
              isConnected={isConnected}
              isSearching={isSearching}
              devices={availableDevices}
              selectedDeviceId={selectedDeviceId}
              onSelectDevice={(id) => setSelectedDeviceId(id || null)}
              onRenameDevice={updateDeviceName}
              onRefreshDevices={refreshDevices}
            />
          ) : (
            <ActiveMirrorView
              sessionState={sessionState}
              activePeer={activePeer}
              localStream={localStream}
              remoteStream={remoteStream}
              onStop={stopMirroring}
            />
          )}
        </div>

        {/* Primary thumb-zone action CTA */}
        {sessionState === 'idle' && (
          <div className="pt-2">
            <button
              type="button"
              disabled={!selectedDeviceId || !isConnected}
              onClick={startShareScreen}
              className={`w-full min-h-[54px] px-6 rounded-2xl text-[16px] font-semibold flex items-center justify-center gap-2.5 transition-all whitespace-nowrap ${
                selectedDeviceId && isConnected
                  ? 'bg-gradient-to-r from-[#3B82F6] to-[#6366F1] text-white shadow-[0_10px_24px_rgba(59,130,246,0.3)] hover:opacity-95 active:scale-[0.99]'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              }`}
            >
              <MonitorUp className="w-5 h-5" />
              <span>Share Screen</span>
            </button>
          </div>
        )}
      </main>

      {incomingRequest && (
        <IncomingPromptModal
          request={incomingRequest}
          onAccept={acceptIncoming}
          onDecline={declineIncoming}
        />
      )}
    </div>
  );
}
