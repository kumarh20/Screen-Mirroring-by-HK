import { AlertCircle, Cast, Info } from 'lucide-react';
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
    captureLimitationReason,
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
    hasRemoteFrames,
    isLowNetwork,
    registerRemoteCanvas,
    registerLocalPreviewCanvas,
    refreshDevices,
    updateDeviceName,
    startShareScreen,
    stopMirroring,
    acceptIncoming,
    declineIncoming,
  } = useScreenMirror();

  const selectedDevice =
    availableDevices.find((d) => d.id === selectedDeviceId) ?? null;
  const canShare = Boolean(selectedDevice && isConnected);

  return (
    <div className="h-dvh overflow-hidden text-[#181D38] flex flex-col">
      <main className="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-6 flex flex-col gap-3">
        <ConnectDeviceHeader />

        {/* Inline browser limitation notice when getDisplayMedia is unavailable */}
        {!captureSupported && captureLimitationReason && sessionState === 'idle' && (
          <div
            role="note"
            className="shrink-0 rounded-2xl bg-amber-50 border border-amber-200/80 px-3.5 py-2.5 flex items-start gap-2.5 text-[12px] text-amber-900"
          >
            <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="leading-snug">{captureLimitationReason}</p>
          </div>
        )}

        {/* Error or status feedback banner */}
        {errorMessage && (
          <div
            role="alert"
            className="shrink-0 rounded-2xl bg-red-50 border border-red-200/80 px-3.5 py-2.5 flex items-start justify-between gap-2.5 text-[12px] text-red-900"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <p className="leading-snug">{errorMessage}</p>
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
            className="shrink-0 rounded-2xl bg-white border border-blue-200/80 px-3.5 py-2.5 flex items-start justify-between gap-2.5 text-[12px] text-[#181D38] shadow-xs"
          >
            <p className="leading-snug">{statusNote}</p>
            <button
              type="button"
              onClick={() => setStatusNote(null)}
              className="text-[#2864F5] font-semibold text-[12px] px-1.5 py-0.5 rounded hover:bg-blue-50 shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {sessionState === 'idle' ? (
          <>
            <div className="flex-1 min-h-0 flex flex-col">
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
            </div>

            <div className="shrink-0">
              <button
                type="button"
                disabled={!canShare}
                onClick={startShareScreen}
                className={`w-full min-h-[54px] px-6 rounded-[20px] text-[16px] font-bold flex items-center justify-center gap-2.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2864F5] ${
                  canShare
                    ? 'bg-gradient-to-r from-[#5CA4FF] via-[#3F7FFF] to-[#2864F5] text-white shadow-[0_12px_28px_rgba(40,100,245,0.34)] hover:brightness-105 active:scale-[0.99] cursor-pointer'
                    : 'bg-[#DCE7FB] text-[#64748B] shadow-sm cursor-not-allowed'
                }`}
              >
                <Cast className="w-5 h-5 shrink-0" />
                <span>
                  {selectedDevice ? `Share Screen · ${selectedDevice.name}` : 'Share Screen'}
                </span>
              </button>
            </div>
          </>
        ) : (
          <ActiveMirrorView
            sessionState={sessionState}
            activePeer={activePeer}
            localStream={localStream}
            remoteStream={remoteStream}
            hasRemoteFrames={hasRemoteFrames}
            isLowNetwork={isLowNetwork}
            registerRemoteCanvas={registerRemoteCanvas}
            registerLocalPreviewCanvas={registerLocalPreviewCanvas}
            onStop={stopMirroring}
          />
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
