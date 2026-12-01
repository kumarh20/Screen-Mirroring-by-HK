import ReplayKit
import Network
import CoreImage
import ImageIO
import UIKit

final class SampleHandler: RPBroadcastSampleHandler {

    private let frameQueue = DispatchQueue(label: "com.hk.screenmirror.ext.frames", qos: .userInteractive)
    private let ciContext = CIContext(options: [
        .useSoftwareRenderer: false,
        .cacheIntermediates: false
    ])
    private let colorSpace = CGColorSpaceCreateDeviceRGB()

    private var connection: NWConnection?
    private var isConnected = false
    private var isConnecting = false
    private var isSending = false
    private var pendingSendCount = 0
    private var lastFrameTime: CFAbsoluteTime = 0
    private var lastConnectAttemptTime: CFAbsoluteTime = 0
    private var stopObserverRegistered = false

    private static let startedNotification = "com.hk.screenmirror.broadcast.started" as CFString
    private static let finishedNotification = "com.hk.screenmirror.broadcast.finished" as CFString
    private static let stopRequestNotification = "com.hk.screenmirror.broadcast.stopRequest" as CFString
    private static let loopbackPort: UInt16 = 49321

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        registerStopObserver()
        frameQueue.async { [weak self] in
            self?.openLoopbackConnection(force: true)
        }
        postDarwinNotification(Self.startedNotification)
    }

    override func broadcastPaused() {
        // Keep connection ready while paused
    }

    override func broadcastResumed() {
        frameQueue.async { [weak self] in
            guard let self = self else { return }
            if !self.isConnected && !self.isConnecting {
                self.openLoopbackConnection(force: true)
            }
        }
    }

    override func broadcastFinished() {
        unregisterStopObserver()
        frameQueue.async { [weak self] in
            self?.closeLoopbackConnection()
        }
        postDarwinNotification(Self.finishedNotification)
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video else { return }

        let now = CFAbsoluteTimeGetCurrent()
        if now - lastFrameTime < 0.044 || isSending || pendingSendCount >= 2 {
            return
        }
        lastFrameTime = now

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        var exifOrientation: Int32 = 1
        if let orientationAttachment = CMGetAttachment(
            sampleBuffer,
            key: RPVideoSampleOrientationKey as CFString,
            attachmentModeOut: nil
        ) as? NSNumber {
            exifOrientation = orientationAttachment.int32Value
        }

        isSending = true
        frameQueue.async { [weak self] in
            guard let self = self else { return }
            defer { self.isSending = false }

            if !self.isConnected {
                if !self.isConnecting || (CFAbsoluteTimeGetCurrent() - self.lastConnectAttemptTime > 1.5) {
                    self.openLoopbackConnection(force: true)
                }
                return
            }

            autoreleasepool {
                var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
                if exifOrientation != 1 {
                    ciImage = ciImage.oriented(forExifOrientation: exifOrientation)
                }

                let extent = ciImage.extent
                guard extent.width > 0 && extent.height > 0 else { return }

                // Capture up to 1440px with cacheIntermediates=false for maximum text clarity within extension RAM limits
                let maxDim: CGFloat = 1440
                let largest = max(extent.width, extent.height)
                let scale = largest > maxDim ? (maxDim / largest) : 1.0

                let targetW = max(2, Int(extent.width * scale) & ~1)
                let targetH = max(2, Int(extent.height * scale) & ~1)

                if extent.origin.x != 0 || extent.origin.y != 0 {
                    ciImage = ciImage.transformed(
                        by: CGAffineTransform(translationX: -extent.origin.x, y: -extent.origin.y)
                    )
                }

                let sx = CGFloat(targetW) / extent.width
                let sy = CGFloat(targetH) / extent.height
                ciImage = ciImage.transformed(by: CGAffineTransform(scaleX: sx, y: sy))

                let outRect = CGRect(x: 0, y: 0, width: targetW, height: targetH)
                ciImage = ciImage.cropped(to: outRect)

                var jpegData = self.ciContext.jpegRepresentation(
                    of: ciImage,
                    colorSpace: self.colorSpace,
                    options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.82]
                )

                if jpegData == nil {
                    if let cgImg = self.ciContext.createCGImage(ciImage, from: outRect) {
                        jpegData = UIImage(cgImage: cgImg).jpegData(compressionQuality: 0.82)
                    }
                }

                guard let payload = jpegData, !payload.isEmpty else { return }
                self.sendFrame(payload)
            }
        }
    }

    private func openLoopbackConnection(force: Bool) {
        if !force && (isConnected || isConnecting) {
            return
        }

        closeLoopbackConnection()

        guard let port = NWEndpoint.Port(rawValue: Self.loopbackPort) else { return }
        isConnecting = true
        lastConnectAttemptTime = CFAbsoluteTimeGetCurrent()

        let params = NWParameters.tcp
        if let tcpOptions = params.defaultProtocolStack.transportProtocol as? NWProtocolTCP.Options {
            tcpOptions.noDelay = true
        }

        let conn = NWConnection(host: NWEndpoint.Host("127.0.0.1"), port: port, using: params)
        connection = conn

        conn.stateUpdateHandler = { [weak self, weak conn] state in
            guard let self = self, let conn = conn, self.connection === conn else { return }
            switch state {
            case .ready:
                self.isConnecting = false
                self.isConnected = true
                self.postDarwinNotification(Self.startedNotification)
            case .failed, .cancelled:
                self.isConnecting = false
                self.isConnected = false
            default:
                break
            }
        }

        conn.start(queue: frameQueue)
    }

    private func closeLoopbackConnection() {
        isConnected = false
        isConnecting = false
        pendingSendCount = 0
        connection?.cancel()
        connection = nil
    }

    private func sendFrame(_ jpegData: Data) {
        guard let conn = connection, isConnected, pendingSendCount < 2 else {
            return
        }

        var len = UInt32(jpegData.count).bigEndian
        var packet = Data(bytes: &len, count: 4)
        packet.append(jpegData)

        pendingSendCount += 1
        conn.send(content: packet, completion: .contentProcessed { [weak self, weak conn] error in
            guard let self = self else { return }
            self.pendingSendCount = max(0, self.pendingSendCount - 1)
            guard let conn = conn, self.connection === conn else { return }
            if error != nil {
                self.isConnected = false
                self.isConnecting = false
            }
        })
    }

    private func postDarwinNotification(_ name: CFString) {
        let center = CFNotificationCenterGetDarwinNotifyCenter()
        CFNotificationCenterPostNotification(center, CFNotificationName(name), nil, nil, true)
    }

    private func registerStopObserver() {
        guard !stopObserverRegistered else { return }
        stopObserverRegistered = true

        let center = CFNotificationCenterGetDarwinNotifyCenter()
        let observer = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterAddObserver(
            center,
            observer,
            { _, observerPtr, _, _, _ in
                guard let ptr = observerPtr else { return }
                let handler = Unmanaged<SampleHandler>.fromOpaque(ptr).takeUnretainedValue()
                DispatchQueue.main.async {
                    let err = NSError(
                        domain: "com.hk.screenmirror",
                        code: 0,
                        userInfo: [NSLocalizedDescriptionKey: "Screen sharing stopped."]
                    )
                    handler.finishBroadcastWithError(err)
                }
            },
            Self.stopRequestNotification,
            nil,
            .deliverImmediately
        )
    }

    private func unregisterStopObserver() {
        guard stopObserverRegistered else { return }
        stopObserverRegistered = false

        let center = CFNotificationCenterGetDarwinNotifyCenter()
        let observer = Unmanaged.passUnretained(self).toOpaque()
        CFNotificationCenterRemoveObserver(
            center,
            observer,
            CFNotificationName(Self.stopRequestNotification),
            nil
        )
    }
}
