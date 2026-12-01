import Foundation
import UIKit
import Capacitor
import ReplayKit
import Network
import AVFoundation

@objc(ScreenMirrorPlugin)
public class ScreenMirrorPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScreenMirrorPlugin"
    public let jsName = "ScreenMirror"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startCapture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setQuality", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopCapture", returnType: CAPPluginReturnPromise)
    ]

    private static let startedNotification = "com.hk.screenmirror.broadcast.started" as CFString
    private static let finishedNotification = "com.hk.screenmirror.broadcast.finished" as CFString
    private static let stopRequestNotification = "com.hk.screenmirror.broadcast.stopRequest" as CFString
    private static let loopbackPort: UInt16 = 49321

    private let serverQueue = DispatchQueue(label: "com.hk.screenmirror.server", qos: .userInteractive)

    private var listener: NWListener?
    private var activeConnection: NWConnection?
    private var rxBuffer = Data()

    private var isCapturing = false
    private var isDispatchingFrame = false
    private var captureWidth = 540
    private var captureHeight = 960
    private var targetMaxDim = 1440
    private var jpegQuality: CGFloat = 0.84
    private var minIntervalSec: CFAbsoluteTime = 0.042
    private var lastDispatchedTime: CFAbsoluteTime = 0
    private var lastDispatchedBase64: String?
    private var staticRefreshTimer: DispatchSourceTimer?

    private var pendingCall: CAPPluginCall?
    private var pickerOverlay: UIView?
    private var audioPlayer: AVAudioPlayer?
    private var audioInterruptionObserver: NSObjectProtocol?
    private var audioRouteChangeObserver: NSObjectProtocol?
    private var hasActiveExtensionIssue = false
    private var observersRegistered = false

    @objc func startCapture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.stopCaptureInternal(notifyExtensionStop: false)

            let screenBounds = UIScreen.main.bounds
            let scale = UIScreen.main.scale
            let rawW = max(2, Int(screenBounds.width * scale))
            let rawH = max(2, Int(screenBounds.height * scale))
            let maxDim = 1440
            let largest = max(rawW, rawH)
            let ratio = largest > maxDim ? Double(maxDim) / Double(largest) : 1.0
            self.captureWidth = max(2, Int(Double(rawW) * ratio) & ~1)
            self.captureHeight = max(2, Int(Double(rawH) * ratio) & ~1)

            self.serverQueue.async {
                self.targetMaxDim = 1440
                self.jpegQuality = 0.82
                self.minIntervalSec = 0.045
                self.lastDispatchedTime = 0
            }

            self.pendingCall = call
            self.isCapturing = true

            self.registerDarwinObservers()
            self.startSilentBackgroundAudio()

            guard self.startLoopbackServer() else {
                self.stopCaptureInternal(notifyExtensionStop: false)
                self.pendingCall = nil
                call.reject("Unable to start local screen receiver socket.")
                return
            }

            self.showBroadcastPickerOverlay()
        }
    }

    @objc func setQuality(_ call: CAPPluginCall) {
        let maxDim = max(360, min(1440, call.getInt("maxDim") ?? 1440))
        let qRaw = max(35, min(92, call.getInt("quality") ?? 84))
        let intervalMs = max(34, min(300, call.getInt("intervalMs") ?? 42))

        serverQueue.async { [weak self] in
            self?.targetMaxDim = maxDim
            self?.jpegQuality = CGFloat(qRaw) / 100.0
            self?.minIntervalSec = Double(intervalMs) / 1000.0
        }
        call.resolve()
    }

    @objc func stopCapture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.stopCaptureInternal(notifyExtensionStop: true)
            call.resolve()
        }
    }

    private func markBroadcastStarted() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.isCapturing else { return }
            self.dismissBroadcastPickerOverlay()
            if self.hasActiveExtensionIssue {
                self.hasActiveExtensionIssue = false
                self.notifyListeners("captureIssue", data: [
                    "message": "",
                    "resolved": true
                ])
            }

            if let call = self.pendingCall {
                self.pendingCall = nil
                call.resolve([
                    "mode": "events",
                    "width": self.captureWidth,
                    "height": self.captureHeight
                ])
            }
        }
    }

    private func handleBroadcastEndedBySystem() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if let call = self.pendingCall {
                self.pendingCall = nil
                self.stopCaptureInternal(notifyExtensionStop: false)
                call.reject("Screen capture permission was denied or cancelled.")
                return
            }

            guard self.isCapturing else { return }
            self.stopCaptureInternal(notifyExtensionStop: false)
            self.notifyListeners("captureStopped", data: [:])
        }
    }

    @objc private func onCancelPickerTapped() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let call = self.pendingCall
            self.pendingCall = nil
            self.stopCaptureInternal(notifyExtensionStop: false)
            call?.reject("Screen capture permission was denied or cancelled.")
        }
    }

    private func stopCaptureInternal(notifyExtensionStop: Bool) {
        isCapturing = false
        isDispatchingFrame = false
        hasActiveExtensionIssue = false
        dismissBroadcastPickerOverlay()

        if notifyExtensionStop {
            let center = CFNotificationCenterGetDarwinNotifyCenter()
            CFNotificationCenterPostNotification(
                center,
                CFNotificationName(Self.stopRequestNotification),
                nil,
                nil,
                true
            )
        }

        unregisterDarwinObservers()
        stopLoopbackServer()
        stopSilentBackgroundAudio()
    }

    // MARK: - Native Broadcast Picker Overlay

    private func showBroadcastPickerOverlay() {
        dismissBroadcastPickerOverlay()
        guard let hostView = bridge?.viewController?.view else { return }

        let overlay = UIView(frame: hostView.bounds)
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        overlay.backgroundColor = UIColor.black.withAlphaComponent(0.45)

        let card = UIView()
        card.translatesAutoresizingMaskIntoConstraints = false
        card.backgroundColor = .white
        card.layer.cornerRadius = 22
        card.layer.shadowColor = UIColor.black.cgColor
        card.layer.shadowOpacity = 0.18
        card.layer.shadowRadius = 24
        card.layer.shadowOffset = CGSize(width: 0, height: 10)
        overlay.addSubview(card)

        let titleLabel = UILabel()
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = "Share Entire iPhone Screen"
        titleLabel.font = UIFont.systemFont(ofSize: 18, weight: .bold)
        titleLabel.textColor = UIColor(red: 0.06, green: 0.09, blue: 0.16, alpha: 1.0)
        titleLabel.textAlignment = .center

        let descLabel = UILabel()
        descLabel.translatesAutoresizingMaskIntoConstraints = false
        descLabel.text = "Tap the record icon below, choose Screen Mirror by HK, and tap Start Broadcast to mirror your Home Screen & all apps."
        descLabel.font = UIFont.systemFont(ofSize: 14, weight: .regular)
        descLabel.textColor = UIColor(red: 0.39, green: 0.45, blue: 0.55, alpha: 1.0)
        descLabel.textAlignment = .center
        descLabel.numberOfLines = 0

        let pickerContainer = UIView()
        pickerContainer.translatesAutoresizingMaskIntoConstraints = false
        pickerContainer.backgroundColor = UIColor(red: 0.23, green: 0.51, blue: 0.96, alpha: 0.12)
        pickerContainer.layer.cornerRadius = 38

        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 76, height: 76))
        let baseBundleId = Bundle.main.bundleIdentifier ?? "com.hk.screenmirror"
        picker.preferredExtension = "\(baseBundleId).BroadcastExtension"
        picker.showsMicrophoneButton = false
        picker.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        pickerContainer.addSubview(picker)

        let cancelButton = UIButton(type: .system)
        cancelButton.translatesAutoresizingMaskIntoConstraints = false
        cancelButton.setTitle("Cancel", for: .normal)
        cancelButton.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
        cancelButton.setTitleColor(UIColor(red: 0.28, green: 0.33, blue: 0.41, alpha: 1.0), for: .normal)
        cancelButton.backgroundColor = UIColor(red: 0.96, green: 0.97, blue: 0.98, alpha: 1.0)
        cancelButton.layer.cornerRadius = 14
        cancelButton.addTarget(self, action: #selector(onCancelPickerTapped), for: .touchUpInside)

        card.addSubview(titleLabel)
        card.addSubview(descLabel)
        card.addSubview(pickerContainer)
        card.addSubview(cancelButton)

        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
            card.widthAnchor.constraint(lessThanOrEqualToConstant: 340),
            card.leadingAnchor.constraint(greaterThanOrEqualTo: overlay.leadingAnchor, constant: 20),
            card.trailingAnchor.constraint(lessThanOrEqualTo: overlay.trailingAnchor, constant: -20),

            titleLabel.topAnchor.constraint(equalTo: card.topAnchor, constant: 24),
            titleLabel.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            titleLabel.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20),

            descLabel.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 10),
            descLabel.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            descLabel.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20),

            pickerContainer.topAnchor.constraint(equalTo: descLabel.bottomAnchor, constant: 20),
            pickerContainer.centerXAnchor.constraint(equalTo: card.centerXAnchor),
            pickerContainer.widthAnchor.constraint(equalToConstant: 76),
            pickerContainer.heightAnchor.constraint(equalToConstant: 76),

            cancelButton.topAnchor.constraint(equalTo: pickerContainer.bottomAnchor, constant: 22),
            cancelButton.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            cancelButton.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20),
            cancelButton.heightAnchor.constraint(equalToConstant: 46),
            cancelButton.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -20)
        ])

        hostView.addSubview(overlay)
        pickerOverlay = overlay

        // Attempt to open Apple's Broadcast sheet immediately; user can still tap the icon if iOS ignores synthetic tap
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self, weak picker] in
            guard let self = self, self.pendingCall != nil, let picker = picker else { return }
            for subview in picker.subviews {
                if let button = subview as? UIButton {
                    button.sendActions(for: .touchUpInside)
                    break
                }
            }
        }
    }

    private func dismissBroadcastPickerOverlay() {
        pickerOverlay?.removeFromSuperview()
        pickerOverlay = nil
    }

    // MARK: - Loopback Frame Receiver (from BroadcastExtension)

    private func startLoopbackServer() -> Bool {
        stopLoopbackServer()

        guard let port = NWEndpoint.Port(rawValue: Self.loopbackPort) else { return false }
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        if let tcpOptions = params.defaultProtocolStack.transportProtocol as? NWProtocolTCP.Options {
            tcpOptions.noDelay = true
        }

        guard let newListener = try? NWListener(using: params, on: port) else {
            return false
        }
        listener = newListener

        newListener.newConnectionHandler = { [weak self] conn in
            guard let self = self, self.isCapturing else {
                conn.cancel()
                return
            }

            self.activeConnection?.cancel()
            self.activeConnection = conn
            self.rxBuffer.removeAll(keepingCapacity: true)

            conn.stateUpdateHandler = { [weak self] state in
                guard let self = self else { return }
                if case .ready = state {
                    self.markBroadcastStarted()
                    self.receiveNextChunk(on: conn)
                }
            }
            conn.start(queue: self.serverQueue)
        }

        newListener.stateUpdateHandler = { [weak self, weak newListener] state in
            guard let self = self, let newListener = newListener, self.listener === newListener else { return }
            if case .failed = state, self.isCapturing {
                self.serverQueue.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                    guard let self = self, self.isCapturing else { return }
                    _ = self.startLoopbackServer()
                }
            }
        }

        newListener.start(queue: serverQueue)
        startStaticRefreshTimer()
        return true
    }

    private func stopLoopbackServer() {
        staticRefreshTimer?.cancel()
        staticRefreshTimer = nil
        lastDispatchedBase64 = nil
        activeConnection?.cancel()
        activeConnection = nil
        listener?.cancel()
        listener = nil
        rxBuffer.removeAll(keepingCapacity: false)
    }

    private func startStaticRefreshTimer() {
        staticRefreshTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: serverQueue)
        timer.schedule(deadline: .now() + 0.9, repeating: 0.9)
        timer.setEventHandler { [weak self] in
            guard let self = self, self.isCapturing, !self.isDispatchingFrame else { return }
            let now = CFAbsoluteTimeGetCurrent()
            guard let base64 = self.lastDispatchedBase64, now - self.lastDispatchedTime >= 0.9 else {
                return
            }
            self.lastDispatchedTime = now
            let w = self.captureWidth
            let h = self.captureHeight
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.isCapturing else { return }
                self.notifyListeners("screenFrame", data: [
                    "frame": base64,
                    "width": w,
                    "height": h
                ])
            }
        }
        staticRefreshTimer = timer
        timer.resume()
    }

    private func receiveNextChunk(on conn: NWConnection) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self = self, self.isCapturing, self.activeConnection === conn else { return }

            if let data = data, !data.isEmpty {
                self.rxBuffer.append(data)
                self.drainFrames()
            }

            if isComplete || error != nil {
                DispatchQueue.main.async { [weak self] in
                    guard let self = self, self.isCapturing else { return }
                    self.hasActiveExtensionIssue = true
                    self.notifyListeners("captureIssue", data: [
                        "message": "iOS broadcast paused — open Control Center if stopped",
                        "resolved": false
                    ])
                }
                return
            }

            self.receiveNextChunk(on: conn)
        }
    }

    private func drainFrames() {
        while rxBuffer.count >= 4 {
            let b0 = UInt32(rxBuffer[rxBuffer.startIndex])
            let b1 = UInt32(rxBuffer[rxBuffer.startIndex + 1])
            let b2 = UInt32(rxBuffer[rxBuffer.startIndex + 2])
            let b3 = UInt32(rxBuffer[rxBuffer.startIndex + 3])
            let frameLen = Int((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)

            if frameLen <= 0 || frameLen > 8_000_000 {
                rxBuffer.removeAll(keepingCapacity: false)
                return
            }

            let totalNeeded = 4 + frameLen
            if rxBuffer.count < totalNeeded {
                return
            }

            let frameStart = rxBuffer.startIndex + 4
            let frameEnd = frameStart + frameLen
            let jpegData = rxBuffer.subdata(in: frameStart..<frameEnd)
            rxBuffer.removeSubrange(rxBuffer.startIndex..<frameEnd)

            if isDispatchingFrame {
                continue
            }

            let now = CFAbsoluteTimeGetCurrent()
            if now - lastDispatchedTime < minIntervalSec {
                continue
            }
            lastDispatchedTime = now
            isDispatchingFrame = true

            var outData = jpegData
            if targetMaxDim < 1400, let image = UIImage(data: jpegData) {
                let largest = max(image.size.width, image.size.height)
                if largest > CGFloat(targetMaxDim) {
                    let ratio = CGFloat(targetMaxDim) / largest
                    let newSize = CGSize(
                        width: max(2, floor(image.size.width * ratio)),
                        height: max(2, floor(image.size.height * ratio))
                    )
                    let format = UIGraphicsImageRendererFormat.default()
                    format.scale = 1.0
                    let renderer = UIGraphicsImageRenderer(size: newSize, format: format)
                    let scaledImg = renderer.image { _ in
                        image.draw(in: CGRect(origin: .zero, size: newSize))
                    }
                    if let recompressed = scaledImg.jpegData(compressionQuality: jpegQuality) {
                        outData = recompressed
                    }
                }
            }

            let base64 = outData.base64EncodedString()
            lastDispatchedBase64 = base64
            let w = captureWidth
            let h = captureHeight

            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                if self.isCapturing {
                    self.notifyListeners("screenFrame", data: [
                        "frame": base64,
                        "width": w,
                        "height": h
                    ])
                }
                self.serverQueue.async {
                    self.isDispatchingFrame = false
                }
            }
        }
    }

    // MARK: - Darwin Notifications

    private func registerDarwinObservers() {
        guard !observersRegistered else { return }
        observersRegistered = true

        let center = CFNotificationCenterGetDarwinNotifyCenter()
        let observer = Unmanaged.passUnretained(self).toOpaque()

        CFNotificationCenterAddObserver(
            center,
            observer,
            { _, observerPtr, _, _, _ in
                guard let ptr = observerPtr else { return }
                let plugin = Unmanaged<ScreenMirrorPlugin>.fromOpaque(ptr).takeUnretainedValue()
                plugin.markBroadcastStarted()
            },
            Self.startedNotification,
            nil,
            .deliverImmediately
        )

        CFNotificationCenterAddObserver(
            center,
            observer,
            { _, observerPtr, _, _, _ in
                guard let ptr = observerPtr else { return }
                let plugin = Unmanaged<ScreenMirrorPlugin>.fromOpaque(ptr).takeUnretainedValue()
                plugin.handleBroadcastEndedBySystem()
            },
            Self.finishedNotification,
            nil,
            .deliverImmediately
        )
    }

    private func unregisterDarwinObservers() {
        guard observersRegistered else { return }
        observersRegistered = false

        let center = CFNotificationCenterGetDarwinNotifyCenter()
        let observer = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterRemoveObserver(center, observer, CFNotificationName(Self.startedNotification), nil)
        CFNotificationCenterRemoveObserver(center, observer, CFNotificationName(Self.finishedNotification), nil)
    }

    // MARK: - Silent Background Audio Keep-Alive

    private func startSilentBackgroundAudio() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try session.setActive(true)

            let wavData = makeSilentWavData()
            let player = try AVAudioPlayer(data: wavData)
            player.numberOfLoops = -1
            player.volume = 0.001
            player.prepareToPlay()
            player.play()
            audioPlayer = player

            if audioInterruptionObserver == nil {
                audioInterruptionObserver = NotificationCenter.default.addObserver(
                    forName: AVAudioSession.interruptionNotification,
                    object: session,
                    queue: .main
                ) { [weak self] notification in
                    guard let self = self, self.isCapturing else { return }
                    guard let info = notification.userInfo,
                          let rawType = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                          let type = AVAudioSession.InterruptionType(rawValue: rawType) else { return }
                    if type == .ended {
                        try? AVAudioSession.sharedInstance().setActive(true)
                        self.audioPlayer?.play()
                    }
                }
            }
            if audioRouteChangeObserver == nil {
                audioRouteChangeObserver = NotificationCenter.default.addObserver(
                    forName: AVAudioSession.routeChangeNotification,
                    object: session,
                    queue: .main
                ) { [weak self] _ in
                    guard let self = self, self.isCapturing else { return }
                    if self.audioPlayer?.isPlaying == false {
                        try? AVAudioSession.sharedInstance().setActive(true)
                        self.audioPlayer?.play()
                    }
                }
            }
        } catch {
            // Non-fatal: continue even if audio session could not activate
        }
    }

    private func stopSilentBackgroundAudio() {
        if let observer = audioInterruptionObserver {
            NotificationCenter.default.removeObserver(observer)
            audioInterruptionObserver = nil
        }
        if let routeObserver = audioRouteChangeObserver {
            NotificationCenter.default.removeObserver(routeObserver)
            audioRouteChangeObserver = nil
        }
        audioPlayer?.stop()
        audioPlayer = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func makeSilentWavData() -> Data {
        let sampleRate: UInt32 = 8000
        let numSamples: UInt32 = 8000
        let dataSize: UInt32 = numSamples * 2
        let chunkSize: UInt32 = 36 + dataSize

        var data = Data()
        data.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // "RIFF"
        var leChunkSize = chunkSize.littleEndian
        data.append(Data(bytes: &leChunkSize, count: 4))
        data.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // "WAVE"
        data.append(contentsOf: [0x66, 0x6D, 0x74, 0x20]) // "fmt "
        let subchunk1Size: UInt32 = 16
        var leSub1 = subchunk1Size.littleEndian
        data.append(Data(bytes: &leSub1, count: 4))
        let audioFormat: UInt16 = 1 // PCM
        var leFmt = audioFormat.littleEndian
        data.append(Data(bytes: &leFmt, count: 2))
        let channels: UInt16 = 1
        var leChan = channels.littleEndian
        data.append(Data(bytes: &leChan, count: 2))
        var leRate = sampleRate.littleEndian
        data.append(Data(bytes: &leRate, count: 4))
        let byteRate: UInt32 = sampleRate * 2
        var leByteRate = byteRate.littleEndian
        data.append(Data(bytes: &leByteRate, count: 4))
        let blockAlign: UInt16 = 2
        var leAlign = blockAlign.littleEndian
        data.append(Data(bytes: &leAlign, count: 2))
        let bitsPerSample: UInt16 = 16
        var leBits = bitsPerSample.littleEndian
        data.append(Data(bytes: &leBits, count: 2))
        data.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // "data"
        var leDataSize = dataSize.littleEndian
        data.append(Data(bytes: &leDataSize, count: 4))
        data.append(Data(count: Int(dataSize)))
        return data
    }
}

public class MirrorViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(ScreenMirrorPlugin())
    }
}
