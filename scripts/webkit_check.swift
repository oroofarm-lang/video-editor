// Release check: run a JavaScript test inside WebKit, the engine of Safari and of the desktop app.
// Build: swiftc -O scripts/webkit_check.swift -o <scratch>/webkit_check
// Run:   <scratch>/webkit_check <page url> scripts/playback_check.js
// The JS file is an async function body; whatever it returns is printed.
import Cocoa
import WebKit

let url = URL(string: CommandLine.arguments[1])!
let script = try! String(contentsOfFile: CommandLine.arguments[2], encoding: .utf8)

final class Runner: NSObject, WKNavigationDelegate {
    let web: WKWebView
    let window: NSWindow
    override init() {
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        let frame = NSRect(x: 0, y: 0, width: 1400, height: 900)
        web = WKWebView(frame: frame, configuration: config)
        window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
        super.init()
        window.contentView = web
        window.orderFront(nil)
        web.navigationDelegate = self
        web.load(URLRequest(url: url))
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): print(value)
            case .failure(let error): print("JS error: \(error)")
            }
            exit(0)
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let runner = Runner()
DispatchQueue.main.asyncAfter(deadline: .now() + 180) { print("timeout"); exit(2) }
app.run()
