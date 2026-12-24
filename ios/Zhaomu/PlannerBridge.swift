import UIKit
import UniformTypeIdentifiers
import WebKit

@MainActor
final class PlannerBridge: NSObject, WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate {
    // WKUserContentController retains this handler for the lifetime of the web view.
    private weak var host: PlannerController?
    private let store: PlanStore
    private var selection: CheckedContinuation<URL?, Never>?

    init(host: PlannerController, store: PlanStore) {
        self.host = host
        self.store = store
        super.init()
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let host, host.trusts(message.webView, frame: message.frameInfo),
              message.name == "planner", let body = message.body as? [String: String],
              let action = body["action"] else { return (nil, "请求无效。") }

        do {
            switch action {
            case "read", "readPrevious":
                return (try await store.read(previous: action == "readPrevious"), nil)
            case "write":
                try await store.write(body["value"] ?? "")
                return ("ok", nil)
            case "import":
                // asCopy gives us a local snapshot. The page confirms the replacement before writing.
                let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.json], asCopy: true)
                guard let file = try await pick(picker, on: host) else { return ("", nil) }
                return (try await readImportCopy(at: file), nil)
            case "export":
                let file = try await store.exportFile(body["value"] ?? "")
                defer { try? FileManager.default.removeItem(at: file) }
                let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
                let destination = try await pick(picker, on: host)
                return (destination == nil ? "" : "ok", nil)
            default:
                return (nil, "不支持的操作。")
            }
        } catch {
            return (nil, error.localizedDescription)
        }
    }

    func readImportCopy(at file: URL) async throws -> String {
        defer { try? FileManager.default.removeItem(at: file) }
        return try await store.readText(at: file)
    }

    private func pick(_ picker: UIDocumentPickerViewController, on host: PlannerController) async throws -> URL? {
        guard selection == nil, host.presentedViewController == nil, host.view.window != nil else {
            throw PickerBusy()
        }
        picker.delegate = self
        picker.modalPresentationStyle = .fullScreen
        picker.isModalInPresentation = true
        return await withCheckedContinuation { continuation in
            selection = continuation
            host.present(picker, animated: true)
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(controller, url: nil)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(controller, url: urls.first)
    }

    private func finish(_ picker: UIDocumentPickerViewController, url: URL?) {
        guard let reply = selection else { return }
        selection = nil
        // Import can immediately trigger a JavaScript confirmation dialog.
        // Resume only once UIKit is ready to present it.
        if let transition = picker.transitionCoordinator, picker.isBeingDismissed,
           transition.animate(alongsideTransition: nil, completion: { _ in reply.resume(returning: url) }) {
            return
        }
        if picker.presentingViewController != nil && !picker.isBeingDismissed {
            picker.dismiss(animated: true) { reply.resume(returning: url) }
        } else {
            reply.resume(returning: url)
        }
    }

    private struct PickerBusy: LocalizedError {
        var errorDescription: String? { "请先关闭当前窗口再试。" }
    }
}
