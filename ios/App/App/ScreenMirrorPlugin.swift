import Foundation
import UIKit
import Capacitor
import ReplayKit
import Network
import CoreImage

@objc(ScreenMirrorPlugin)
public class ScreenMirrorPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScreenMirrorPlugin"
    public let jsName = "ScreenMirror"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startCapture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopCapture", returnType: CAPPluginReturnPromise)
    ]

    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let frameQueue = DispatchQueue(label: "com.hk.screenmirror.frames", qos: .userInteractive)

    private var listener: NWListener?
    private var activeConnection: NWConnection?
    private var isCapturing = false
    private var isSending = false
    private var lastFrameTime: CFAbsoluteTime = 0
    private var lastJpegData: Data?
    private var captureWidth = 720
    private var captureHeight = 1280

    @objc func startCapture(_ call: CAPPluginCall) {
        let recorder = RPScreenRecorder.shared()
        guard recorder.isAvailable else {
            call.reject("Screen recording (ReplayKit) is currently unavailable on this iOS device.")
            return
        }

        stopResourcesOnly()

        let screenBounds = UIScreen.main.bounds
        let scale = UIScreen.main.scale
        let rawW = max(2, Int(screenBounds.width * scale))
        let rawH = max(2, Int(screenBounds.height * scale))
        let maxDim = 960
        let largest = max(rawW, rawH)
        let ratio = largest > maxDim ? Double(maxDim) / Double(largest) : 1.0
        captureWidth = max(2, Int(Double(rawW) * ratio) & ~1)
        captureHeight = max(2, Int(Double(rawH) * ratio) & ~1)

        do {
            let wsOptions = NWProtocolWebSocket.Options()
            wsOptions.autoReplyPing = true
            let params = NWParameters.tcp
            params.allowLocalEndpointReuse = true
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: .any)
            params.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)

            let nwListener = try NWListener(using: params)
            self.listener = nwListener

            var resolved = false

            nwListener.newConnectionHandler = { [weak self] connection in
                guard let self = self else { return }
                self.frameQueue.async {
                    self.activeConnection?.cancel()
                    self.activeConnection = connection
                    connection.stateUpdateHandler = { state in
                        if case .ready = state, let initial = self.lastJpegData {
                            self.sendFrameData(initial, on: connection)
                        }
                    }
                    connection.start(queue: self.frameQueue)
                }
            }

            nwListener.stateUpdateHandler = { [weak self] state in
                guard let self = self else { return }
                switch state {
                case .ready:
                    if let boundPort = nwListener.port?.rawValue, !resolved {
                        resolved = true
                        self.beginReplayKitCapture(port: Int(boundPort), call: call)
                    }
                case .failed(let error):
                    if !resolved {
                        resolved = true
                        self.stopResourcesOnly()
                        call.reject("Failed to start local frame server: \(error.localizedDescription)")
                    }
                default:
                    break
                }
            }

            nwListener.start(queue: frameQueue)
        } catch {
            stopResourcesOnly()
            call.reject("Unable to initialize iOS screen capture socket: \(error.localizedDescription)")
        }
    }

    private func beginReplayKitCapture(port: Int, call: CAPPluginCall) {
        let recorder = RPScreenRecorder.shared()
        recorder.isMicrophoneEnabled = false
        isCapturing = true

        recorder.startCapture(handler: { [weak self] sampleBuffer, bufferType, error in
            guard let self = self, self.isCapturing else { return }
            if error != nil || bufferType != .video { return }

            let now = CFAbsoluteTimeGetCurrent()
            if now - self.lastFrameTime < 0.045 || self.isSending { return }
            self.lastFrameTime = now

            guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

            self.frameQueue.async {
                guard self.isCapturing else { return }
                var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
                let extent = ciImage.extent
                if extent.width > 0 && extent.height > 0 {
                    let sx = CGFloat(self.captureWidth) / extent.width
                    let sy = CGFloat(self.captureHeight) / extent.height
                    ciImage = ciImage.transformed(by: CGAffineTransform(scaleX: sx, y: sy))
                }

                let colorSpace = CGColorSpaceCreateDeviceRGB()
                if let jpegData = self.ciContext.jpegRepresentation(
                    of: ciImage,
                    colorSpace: colorSpace,
                    options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.65]
                ) {
                    self.lastJpegData = jpegData
                    if let conn = self.activeConnection {
                        self.sendFrameData(jpegData, on: conn)
                    }
                }
            }
        }, completionHandler: { [weak self] error in
            guard let self = self else { return }
            if let error = error {
                self.stopResourcesOnly()
                call.reject("Screen capture permission denied or failed: \(error.localizedDescription)")
                return
            }

            call.resolve([
                "port": port,
                "width": self.captureWidth,
                "height": self.captureHeight
            ])
        })
    }

    private func sendFrameData(_ data: Data, on connection: NWConnection) {
        isSending = true
        let metadata = NWProtocolWebSocket.Metadata(opcode: .binary)
        let context = NWConnection.ContentContext(identifier: "frame", metadata: [metadata])
        connection.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed({ [weak self] _ in
            self?.isSending = false
        }))
    }

    @objc func stopCapture(_ call: CAPPluginCall) {
        stopResourcesOnly()
        call.resolve()
    }

    private func stopResourcesOnly() {
        isCapturing = false
        let recorder = RPScreenRecorder.shared()
        if recorder.isRecording {
            recorder.stopCapture { _ in }
        }
        frameQueue.async { [weak self] in
            self?.activeConnection?.cancel()
            self?.activeConnection = nil
            self?.listener?.cancel()
            self?.listener = nil
            self?.lastJpegData = nil
            self?.isSending = false
        }
    }
}

public class MirrorViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(ScreenMirrorPlugin())
    }
}
