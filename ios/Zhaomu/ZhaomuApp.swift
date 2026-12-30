import SwiftUI
import UIKit
import WebKit

@main
struct ZhaomuApp: App {
    var body: some Scene {
        WindowGroup {
            PlannerView()
                .ignoresSafeArea()
                .preferredColorScheme(.light)
        }
    }
}

private struct PlannerView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> PlannerController { PlannerController() }
    func updateUIViewController(_ controller: PlannerController, context: Context) {}
}

final class PlannerController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let page = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "Web")
    private(set) var browser: WKWebView!
    var store = PlanStore()
    private let retry = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Paper")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        // Never report a save to this nonpersistent web view as a durable native save.
        installBootstrapScripts(on: configuration.userContentController)
        let bridge = PlannerBridge(host: self, store: store)
        configuration.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "planner")
        browser = WKWebView(frame: view.bounds, configuration: configuration)
        browser.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        browser.navigationDelegate = self
        browser.uiDelegate = self
        browser.isOpaque = false
        browser.backgroundColor = .clear
        browser.scrollView.backgroundColor = .clear
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.scrollView.bounces = false
        browser.scrollView.keyboardDismissMode = .interactive
        browser.allowsLinkPreview = false
        view.addSubview(browser)

        retry.tintColor = UIColor(red: 171/255, green: 79/255, blue: 50/255, alpha: 1)
        retry.setTitle("Meridian 未能载入，轻点重试", for: .normal)
        retry.translatesAutoresizingMaskIntoConstraints = false
        retry.addTarget(self, action: #selector(loadPage), for: .touchUpInside)
        view.addSubview(retry)
        NSLayoutConstraint.activate([
            retry.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            retry.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 48)
        ])
        loadPage()
    }

    private func installBootstrapScripts(on controller: WKUserContentController) {
        controller.removeAllUserScripts()
        let activeIcon = PlannerBridge.currentAppIconId()
        controller.addUserScript(WKUserScript(
            source: "window.__ZHAOMU_IOS__ = true; window.__MERIDIAN_ICON__ = \"\(activeIcon)\";",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    @objc private func loadPage() {
        guard let page else { retry.isHidden = false; return }
        retry.isHidden = true
        installBootstrapScripts(on: browser.configuration.userContentController)
        // The only additional files this document can load are the bundled web assets.
        browser.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
    }

    private func isPage(_ url: URL?) -> Bool {
        guard let page, let url, url.isFileURL,
              ["", "localhost"].contains(url.host ?? "") else { return false }
        return url.resolvingSymlinksInPath().path == page.resolvingSymlinksInPath().path
    }

    func trusts(_ webView: WKWebView?, frame: WKFrameInfo) -> Bool {
        webView === browser && frame.isMainFrame && isPage(frame.request.url) && isPage(webView?.url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame?.isMainFrame == true, isPage(action.request.url) else { return .cancel }
        return .allow
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { loadPage() }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { retry.isHidden = false }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFail: navigation, withError: error)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async -> Bool {
        guard trusts(webView, frame: frame), presentedViewController == nil else { return false }
        return await withCheckedContinuation { reply in
            let alert = UIAlertController(title: "Meridian", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in reply.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in reply.resume(returning: true) })
            present(alert, animated: true)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async {
        guard trusts(webView, frame: frame), presentedViewController == nil else { return }
        await withCheckedContinuation { (reply: CheckedContinuation<Void, Never>) in
            let alert = UIAlertController(title: "Meridian", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "好", style: .default) { _ in reply.resume() })
            present(alert, animated: true)
        }
    }
}
