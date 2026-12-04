import SwiftUI
import UIKit
import WebKit

@main
struct PosaApp: App {
    var body: some Scene {
        WindowGroup {
            PosaWebView()
                .ignoresSafeArea(.container)
        }
    }
}

struct PosaWebView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WebViewController { WebViewController() }
    func updateUIViewController(_ controller: WebViewController, context: Context) {}
}

final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let bridge = NativeBridge()
    private let server = AppAssetServer.shared
    private var webView: WKWebView!

    override func loadView() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.userContentController.add(bridge, name: BridgeConstants.handlerName)
        configuration.userContentController.addUserScript(WKUserScript(
            source: BridgeConstants.bootstrap, injectionTime: .atDocumentStart, forMainFrameOnly: true
        ))
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        bridge.attach(self)
        view = webView
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.targetFrame == nil, let url = action.request.url {
            if AppAssetServer.owns(url) { webView.load(action.request) }
            else if action.navigationType == .linkActivated && url.scheme == "https" { UIApplication.shared.open(url) }
        }
        return nil
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        server.start { [weak self] ready in
            guard let self else { return }
            if ready {
                self.webView.load(URLRequest(url: AppAssetServer.origin, cachePolicy: .reloadIgnoringLocalCacheData))
            } else {
                let label = UILabel()
                label.text = "Posa 无法载入内置资源。请重新打开应用。"
                label.textAlignment = .center
                label.numberOfLines = 0
                self.view = label
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if AppAssetServer.owns(url) {
            return decisionHandler(.allow)
        }
        if action.navigationType == .linkActivated && url.scheme == "https" {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func emit(_ name: String, _ detail: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8) else { return }
        let script = "window.dispatchEvent(new CustomEvent('\(name)',{detail:\(json)}));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }
}
