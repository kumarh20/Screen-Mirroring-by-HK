import Foundation
import UIKit
import Capacitor
import ReplayKit
import CoreImage

@objc(ScreenMirrorPlugin)
public class ScreenMirrorPlugin: CAPPlugin, CAPBridgedPlugin, RPScreenRecorderDelegate {
    public let identifier = "ScreenMirrorPlugin"
    public let jsName = "ScreenMirror"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startCapture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopCapture", returnType: CAPPluginReturnPromise)
    ]

    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let frameQueue = DispatchQueue(label: "com.hk.screenmirror.frames", qos: .userInteractive)

    private var isCapturing = false
    private var isEncoding = false
    private var lastFrameTime: CFAbsoluteTime = 0
    private var captureWidth = 540
    private var captureHeight = 960

    @objc func startCapture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let recorder = RPScreenRecorder.shared()
            guard recorder.isAvailable else {
                call.reject("Screen recording (ReplayKit) is currently unavailable on this iOS device.")
                return
            }

            self.stopCaptureSync()

            let screenBounds = UIScreen.main.bounds
            let scale = UIScreen.main.scale
            let rawW = max(2, Int(screenBounds.width * scale))
            let rawH = max(2, Int(screenBounds.height * scale))
            let maxDim = 720
            let largest = max(rawW, rawH)
            let ratio = largest > maxDim ? Double(maxDim) / Double(largest) : 1.0
            self.captureWidth = max(2, Int(Double(rawW) * ratio) & ~1)
            self.captureHeight = max(2, Int(Double(rawH) * ratio) & ~1)

            recorder.delegate = self
            recorder.isMicrophoneEnabled = false
            self.isCapturing = true

            recorder.startCapture(handler: { [weak self] sampleBuffer, bufferType, error in
                guard let self = self, self.isCapturing else { return }
                if error != nil || bufferType != .video { return }

                let now = CFAbsoluteTimeGetCurrent()
                if now - self.lastFrameTime < 0.065 || self.isEncoding { return }
                self.lastFrameTime = now

                guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

                self.isEncoding = true
                self.frameQueue.async {
                    defer { self.isEncoding = false }
                    guard self.isCapturing else { return }

                    var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
                    let extent = ciImage.extent
                    guard extent.width > 0 && extent.height > 0 else { return }

                    let translate = CGAffineTransform(translationX: -extent.origin.x, y: -extent.origin.y)
                    let sx = CGFloat(self.captureWidth) / extent.width
                    let sy = CGFloat(self.captureHeight) / extent.height
                    ciImage = ciImage.transformed(by: translate.scaledBy(x: sx, y: sy))

                    let targetRect = CGRect(x: 0, y: 0, width: self.captureWidth, height: self.captureHeight)
                    let colorSpace = CGColorSpaceCreateDeviceRGB()

                    var jpegData = self.ciContext.jpegRepresentation(
                        of: ciImage,
                        colorSpace: colorSpace,
                        options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.55]
                    )

                    if jpegData == nil, let cgImg = self.ciContext.createCGImage(ciImage, from: targetRect) {
                        jpegData = UIImage(cgImage: cgImg).jpegData(compressionQuality: 0.55)
                    }

                    guard let finalData = jpegData else { return }
                    let base64 = finalData.base64EncodedString()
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
            }, completionHandler: { [weak self] error in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let error = error {
                        self.stopCaptureSync()
                        call.reject("Screen capture permission denied or failed: \(error.localizedDescription)")
                        return
                    }

                    call.resolve([
                        "mode": "events",
                        "width": self.captureWidth,
                        "height": self.captureHeight
                    ])
                }
            })
        }
    }

    @objc func stopCapture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.stopCaptureSync()
            call.resolve()
        }
    }

    public func screenRecorder(_ screenRecorder: RPScreenRecorder, didStopRecordingWith previewViewController: RPPreviewViewController?, error: Error?) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.isCapturing {
                self.stopCaptureSync()
                self.notifyListeners("captureStopped", data: [:])
            }
        }
    }

    private func stopCaptureSync() {
        isCapturing = false
        isEncoding = false
        let recorder = RPScreenRecorder.shared()
        if recorder.isRecording {
            recorder.stopCapture { _ in }
        }
    }
}

public class MirrorViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(ScreenMirrorPlugin())
    }
}
