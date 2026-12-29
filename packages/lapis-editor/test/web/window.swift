import AppKit
import WebKit
class Handler: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let line = message.body as! String
        if line == "DONE" { exit(0) }
        if line.hasPrefix("ERROR") {
            FileHandle.standardError.write(Data((line+"\n").utf8))
            exit(1)
        }
        print(line)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let conf = WKWebViewConfiguration()
let handler = Handler()
conf.userContentController.add(handler, name: "log")
let rect = NSRect(x: 0, y: 0, width: 850, height: 700)
let view = WKWebView(frame: rect,configuration: conf)
let window = NSWindow(contentRect: rect,styleMask: [.titled,.closable],backing: .buffered,defer: false)
window.contentView = view
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
view.load(URLRequest(url:URL(string:CommandLine.arguments[1])!,cachePolicy:.reloadIgnoringLocalCacheData))
// Keep diagnostics separate from the JSONL stream, including load failures.
Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { _ in
    view.evaluateJavaScript("performance.getEntriesByType('resource').length") { count, error in
        let status = error?.localizedDescription ?? "loaded resources " + String(describing: count)
        FileHandle.standardError.write(Data((status+"\n").utf8))
    }
}
DispatchQueue.main.asyncAfter(deadline: .now()+120) {
    FileHandle.standardError.write(Data("WebKit timeout\n".utf8))
    exit(2)
}
app.run()
