import ReplayKit
import Network
import CoreImage
import ImageIO
import UIKit

final class SampleHandler: RPBroadcastSampleHandler {

    private let frameQueue = DispatchQueue(label: "com.hk.screenmirror.ext.frames", qos: .userInteractive)
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let colorSpace = CGColorSpaceCreateDeviceRGB()

    private var connection: NWConnection?
    private var isConnected = false
    private var isSending = false
    private var lastFrameTime: CFAbsoluteTime = 0
    private var stopObserverRegistered = false

    private static let startedNotification = "com.hk.screenmirror.broadcast.started" as CFString
    private static let finishedNotification = "com.hk.screenmirror.broadcast.finished" as CFString
    private static let stopRequestNotification = "com.hk.screenmirror.broadcast.stopRequest" as CFString
    private static let loopbackPort: UInt16 = 49321

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        registerStopObserver()
        openLoopbackConnection()
        postDarwinNotification(Self.startedNotification)
    }

    override func broadcastPaused() {
        // Keep connection ready while paused
    }

    override func broadcastResumed() {
        if connection == nil {
            openLoopbackConnection()
        }
    }

    override func broadcastFinished() {
        unregisterStopObserver()
        closeLoopbackConnection()
        postDarwinNotification(Self.finishedNotification)
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .video else { return }

        let now = CFAbsoluteTimeGetCurrent()
        if now - lastFrameTime < 0.045 || isSending {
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

            autoreleasepool {
                var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
                if exifOrientation != 1 {
                    ciImage = ciImage.oriented(forExifOrientation: exifOrientation)
                }

                let extent = ciImage.extent
                guard extent.width > 0 && extent.height > 0 else { return }

                let maxDim: CGFloat = 960
                let largest = max(extent.width, extent.height)
                let scale = largest > maxDim ? (maxDim / largest) : 1.0

                let targetW = max(2, Int(extent.width * scale) & ~1)
                let targetH = max(2, Int(extent.height * scale) & ~1)

                let translate = CGAffineTransform(translationX: -extent.origin.x, y: -extent.origin.y)
                let sx = CGFloat(targetW) / extent.width
                let sy = CGFloat(targetH) / extent.height
                ciImage = ciImage.transformed(by: translate.scaledBy(x: sx, y: sy))

                var jpegData = self.ciContext.jpegRepresentation(
                    of: ciImage,
                    colorSpace: self.colorSpace,
                    options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.68]
                )

                if jpegData == nil {
                    let rect = CGRect(x: 0, y: 0, width: targetW, height: targetH)
                    if let cgImg = self.ciContext.createCGImage(ciImage, from: rect) {
                        jpegData = UIImage(cgImage: cgImg).jpegData(compressionQuality: 0.68)
                    }
                }

                guard let payload = jpegData, !payload.isEmpty else { return }
                self.sendFrame(payload)
            }
        }
    }

    private func openLoopbackConnection() {
        closeLoopbackConnection()

        guard let port = NWEndpoint.Port(rawValue: Self.loopbackPort) else { return }
        let conn = NWConnection(host: NWEndpoint.Host("127.0.0.1"), port: port, using: .tcp)
        connection = conn

        conn.stateUpdateHandler = { [weak self] state in
            guard let self = self else { return }
            switch state {
            case .ready:
                self.isConnected = true
                self.postDarwinNotification(Self.startedNotification)
            case .failed, .cancelled:
                self.isConnected = false
            default:
                break
            }
        }

        conn.start(queue: frameQueue)
    }

    private func closeLoopbackConnection() {
        isConnected = false
        connection?.cancel()
        connection = nil
    }

    private func sendFrame(_ jpegData: Data) {
        guard let conn = connection, isConnected else {
            openLoopbackConnection()
            return
        }

        var len = UInt32(jpegData.count).bigEndian
        var packet = Data(bytes: &len, count: 4)
        packet.append(jpegData)

        conn.send(content: packet, completion: .contentProcessed { [weak self] error in
            if error != nil {
                self?.isConnected = false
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
