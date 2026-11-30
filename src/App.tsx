import { AlertCircle, Info } from 'lucide-react';
import { ActiveMirrorView } from './components/ActiveMirrorView';
import { ConnectDeviceHeader } from './components/ConnectDeviceHeader';
import { DeviceDiscoveryCard } from './components/DeviceDiscoveryCard';
import { IncomingPromptModal } from './components/IncomingPromptModal';
import { ScreenMirrorHeroCard } from './components/ScreenMirrorHeroCard';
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

  return (
    <div className="min-h-dvh text-[#181D38] flex flex-col">
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 pt-6 pb-8 sm:px-6 sm:pt-10 sm:pb-12 flex flex-col gap-5">
        <ConnectDeviceHeader />

        {/* Inline browser limitation notice when getDisplayMedia is unavailable */}
        {!captureSupported && captureLimitationReason && sessionState === 'idle' && (
          <div
            role="note"
            className="rounded-2xl bg-amber-50 border border-amber-200/80 px-4 py-3 flex items-start gap-3 text-[13px] text-amber-900"
          >
            <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="leading-relaxed">{captureLimitationReason}</p>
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
            className="rounded-2xl bg-white border border-blue-200/80 px-4 py-3 flex items-start justify-between gap-3 text-[13px] text-[#181D38] shadow-xs"
          >
            <p className="leading-relaxed">{statusNote}</p>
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
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            <ScreenMirrorHeroCard
              selectedDevice={selectedDevice}
              isConnected={isConnected}
              onStartShare={startShareScreen}
            />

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
