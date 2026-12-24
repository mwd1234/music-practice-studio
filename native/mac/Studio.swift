import AppKit
import AVFoundation
import WebKit

private let appName = "Music Practice Studio"
private let smoke = CommandLine.arguments.contains("--smoke-test")

// Never use the launcher's stdout as an arbitrary URL or a shell command.
private func studioAddress(_ text: String) -> URL? {
    let prefix = "\(appName) is ready at http://localhost:"
    for line in text.split(whereSeparator: \.isNewline) where line.hasPrefix(prefix) {
        let tail = line.dropFirst(prefix.count)
        guard tail.hasSuffix("/studio/"), let port = UInt16(tail.dropLast("/studio/".count)), port > 0 else { continue }
        return URL(string: "http://localhost:\(port)/studio/")
    }
    return nil
}

@MainActor
private final class Studio: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 810),
                                  styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                  backing: .buffered, defer: false)
    private let service = Process()
    private let input = Pipe()
    private var home: URL?
    private var stopping = false
    private var result: Int32 = 1
    private var downloads: [WKDownload: URL] = [:]
    private let web: WKWebView = {
        let config = WKWebViewConfiguration()
        if smoke { config.websiteDataStore = .nonPersistent() }
        config.mediaTypesRequiringUserActionForPlayback = []
        return WKWebView(frame: .zero, configuration: config)
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenu()
        window.title = appName
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 480, height: 460)
        window.backgroundColor = NSColor(srgbRed: 0.977, green: 0.969, blue: 0.945, alpha: 1)
        window.center()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        let loading = NSTextField(labelWithString: "Opening Music Practice Studio…")
        loading.font = .systemFont(ofSize: 18, weight: .medium)
        loading.textColor = NSColor(srgbRed: 0.10, green: 0.18, blue: 0.19, alpha: 1)
        loading.translatesAutoresizingMaskIntoConstraints = false
        let content = window.contentView!
        content.addSubview(loading)
        loading.centerXAnchor.constraint(equalTo: content.centerXAnchor).isActive = true
        loading.centerYAnchor.constraint(equalTo: content.centerYAnchor).isActive = true
        web.frame = content.bounds
        web.autoresizingMask = [.width, .height]
        content.addSubview(web)
        web.isHidden = true
        if !smoke {
            window.setFrameAutosaveName("Studio")
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
        do { try startService() }
        catch { failed(error.localizedDescription) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 45) {
            if !self.stopping && (smoke || self.home == nil) { self.failed("Studio took too long to start.") }
        }
    }

    private func startService() throws {
        let contents = Bundle.main.bundleURL.appendingPathComponent("Contents")
        let root = contents.appendingPathComponent("Resources/Studio")
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: false)
        service.executableURL = contents.appendingPathComponent("MacOS/node")
        service.currentDirectoryURL = root
        service.arguments = ["--jitless", root.appendingPathComponent("scripts/launch.mjs").path, "--no-browser"]
            + (smoke ? ["--beta-smoke"] : [])
        var environment = ProcessInfo.processInfo.environment
        for key in ["NODE_OPTIONS", "NODE_PATH", "PORT", "STUDIO_SMOKE"] { environment[key] = nil }
        environment["STUDIO_DESKTOP"] = "1"
        environment["STUDIO_BETA"] = "1"
        environment["HOME"] = NSHomeDirectory()
        environment["STUDIO_CONTAINER"] = support.appendingPathComponent(appName).path
        service.environment = environment
        let output = Pipe()
        service.standardInput = input
        service.standardOutput = output
        service.standardError = output
        try service.run()

        let child = service
        DispatchQueue.global(qos: .userInitiated).async {
            var data = Data()
            while true {
                let chunk = output.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                data.append(chunk)
                if data.count > 65536 { data.removeFirst(data.count - 65536) }
                if let address = studioAddress(String(decoding: data, as: UTF8.self)) {
                    DispatchQueue.main.async {
                        guard !self.stopping && self.home == nil else { return }
                        self.home = address
                        self.navigate("/studio/")
                    }
                }
            }
            child.waitUntilExit()
            let success = child.terminationReason == .exit && child.terminationStatus == 0
            let text = String(decoding: data, as: UTF8.self)
            if smoke {
                DispatchQueue.main.async { self.serviceEnded(success, text) }
                return
            }
            // Cmd+Q can switch AppKit to a modal event loop. Deliver the
            // shutdown reply in both modes so it never waits on a blocked queue.
            RunLoop.main.perform(inModes: [.default, .modalPanel]) {
                MainActor.assumeIsolated { self.serviceEnded(success, text) }
            }
            CFRunLoopWakeUp(CFRunLoopGetMain())
        }
    }

    private func serviceEnded(_ success: Bool, _ text: String) {
        if stopping {
            if smoke {
                FileHandle.standardOutput.write(Data(text.utf8))
                exit(success ? result : 1)
            }
            NSApp.reply(toApplicationShouldTerminate: true)
        } else if !success || home == nil || !text.contains("Studio is already running.") {
            failed("The local practice service stopped.\n" + text.suffix(500))
        }
    }

    private func failed(_ message: String) {
        guard !stopping else { return }
        if smoke {
            FileHandle.standardError.write(Data((message + "\n").utf8))
            finishCheck(false)
            return
        }
        let alert = NSAlert()
        alert.messageText = "Studio couldn’t open"
        alert.informativeText = message
        alert.addButton(withTitle: "Quit Studio")
        alert.beginSheetModal(for: window) { _ in NSApp.terminate(nil) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard service.isRunning else { return .terminateNow }
        stop()
        return .terminateLater
    }

    private func stop() {
        stopping = true
        web.stopLoading()
        // EOF only reaches the helper launched by this process. Never stop a
        // previous Studio process or an unrelated listener on the default port.
        try? input.fileHandleForWriting.write(contentsOf: Data("quit\n".utf8))
        try? input.fileHandleForWriting.close()
        let timer = Timer(timeInterval: smoke ? 15 : 6, repeats: false) { _ in
            MainActor.assumeIsolated {
                if self.service.isRunning { self.service.terminate() }
                if smoke {
                    FileHandle.standardError.write(Data("Studio helper did not finish shutdown in time.\n".utf8))
                    exit(1)
                }
                NSApp.reply(toApplicationShouldTerminate: true)
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        RunLoop.main.add(timer, forMode: .modalPanel)
    }

    private func installMenu() {
        let menu = NSMenu()
        func section(_ title: String) -> NSMenu {
            let submenu = NSMenu(title: title)
            menu.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = submenu
            return submenu
        }
        let app = section(appName)
        app.addItem(withTitle: "About \(appName)", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide \(appName)", action: #selector(NSApp.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit \(appName)", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let file = section("File")
        file.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = section("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let view = section("View")
        view.addItem(withTitle: "Studio Home", action: #selector(showHome), keyEquivalent: "H").target = self
        view.addItem(withTitle: "Piano", action: #selector(showPiano), keyEquivalent: "1").target = self
        view.addItem(withTitle: "Guitar", action: #selector(showGuitar), keyEquivalent: "2").target = self
        view.addItem(.separator())
        view.addItem(withTitle: "Back", action: #selector(back), keyEquivalent: "[").target = self
        view.addItem(withTitle: "Forward", action: #selector(forward), keyEquivalent: "]").target = self
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
        view.addItem(.separator())
        view.addItem(withTitle: "Zoom In", action: #selector(zoomIn), keyEquivalent: "=").target = self
        view.addItem(withTitle: "Zoom Out", action: #selector(zoomOut), keyEquivalent: "-").target = self
        view.addItem(withTitle: "Actual Size", action: #selector(actualSize), keyEquivalent: "0").target = self
        view.addItem(.separator())
        let full = view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        full.keyEquivalentModifierMask = [.control, .command]
        NSApp.mainMenu = menu
    }

    @objc private func showHome() { navigate("/studio/") }
    @objc private func showPiano() { navigate("/index.html") }
    @objc private func showGuitar() { navigate("/guitar/") }
    @objc private func back() { web.goBack() }
    @objc private func forward() { web.goForward() }
    @objc private func reload() { web.reload() }
    @objc private func zoomIn() { web.pageZoom = min(2, web.pageZoom + 0.1) }
    @objc private func zoomOut() { web.pageZoom = max(0.65, web.pageZoom - 0.1) }
    @objc private func actualSize() { web.pageZoom = 1 }

    private func navigate(_ path: String) {
        guard let home, let url = URL(string: path, relativeTo: home)?.absoluteURL else { return }
        web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func local(_ url: URL?) -> Bool {
        guard let url, let port = home?.port else { return false }
        return url.scheme == "http" && url.host == "localhost" && url.port == port &&
            url.user == nil && url.password == nil
    }

    private func trusted(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame && origin.protocol == "http" && origin.host == "localhost" && origin.port == home?.port
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload, trusted(action.sourceFrame), let port = home?.port,
           url.absoluteString.hasPrefix("blob:http://localhost:\(port)/") {
            decisionHandler(.download)
        } else if local(url) {
            if action.targetFrame == nil {
                decisionHandler(.cancel)
                webView.load(action.request)
            } else { decisionHandler(.allow) }
        } else {
            decisionHandler(.cancel)
            // Never launch an arbitrary app or send a practice URL to a browser.
            if !smoke && action.navigationType == .linkActivated && url.scheme == "https" {
                let alert = NSAlert()
                alert.messageText = "This link leads outside Studio"
                alert.informativeText = url.absoluteString
                alert.addButton(withTitle: "Cancel")
                alert.addButton(withTitle: "Copy Link")
                alert.beginSheetModal(for: window) { response in
                    if response == .alertSecondButtonReturn {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(url.absoluteString, forType: .string)
                    }
                }
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(local(response.response.url) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        web.isHidden = false
        window.makeFirstResponder(web)
        if smoke { checkPage() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { failed(error.localizedDescription) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFail: navigation, withError: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if smoke { failed("The practice window closed unexpectedly.") }
        else { webView.reload() }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard trusted(frame), !smoke else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        guard !smoke, type == .microphone, trusted(frame), origin.protocol == "http",
              origin.host == "localhost", origin.port == home?.port else { decisionHandler(.deny); return }
        AVCaptureDevice.requestAccess(for: .audio) { allowed in
            DispatchQueue.main.async { decisionHandler(allowed ? .grant : .deny) }
        }
    }

    // Let WebKit resolve blob URLs while they're still live. The save panel may
    // stay open longer than the page's URL revocation timer.
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let name = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        guard name.hasSuffix(".mpsbackup") || name.hasSuffix(".json") else {
            completionHandler(nil)
            downloadError("The export filename was unexpected.")
            return
        }
        let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: false)
            let file = temporary.appendingPathComponent(name)
            downloads[download] = file
            completionHandler(file)
        } catch {
            completionHandler(nil)
            downloadError(error.localizedDescription)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: download) else { return }
        if smoke {
            let valid = file.pathExtension == "mpsbackup" &&
                (try? String(contentsOf: file, encoding: .utf8))?.hasPrefix(#"{"format":"music-practice-studio","version":1,"#) == true
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            if valid {
                print("Studio backup export passed.")
                showPiano()
            } else { failed("The backup download was incomplete.") }
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = file.lastPathComponent
        panel.beginSheetModal(for: window) { response in
            defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
            guard response == .OK, let destination = panel.url else { return }
            do { try Data(contentsOf: file, options: .mappedIfSafe).write(to: destination, options: .atomic) }
            catch { self.downloadError(error.localizedDescription) }
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard let file = downloads.removeValue(forKey: download) else { return }
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        downloadError(error.localizedDescription)
    }

    private func downloadError(_ message: String) {
        if smoke { failed(message); return }
        let alert = NSAlert()
        alert.messageText = "Studio couldn’t save the export"
        alert.informativeText = message
        alert.beginSheetModal(for: window)
    }

    // Test the installed app against the ephemeral local library. Wait for the
    // page's JS to run, rather than accepting a static shell with a 200 status.
    private func checkPage() {
        guard !stopping, let page = web.url?.path else { return }
        let probe: String
        switch page {
        case "/studio": probe = """
            document.querySelector('meta[name="studio-beta"]')?.content === 'mac' &&
            !document.querySelector('#studioBackup').hidden && !!document.querySelector('#openPiano') &&
            !!document.querySelector('#openGuitar') && window.isSecureContext &&
            typeof navigator.mediaDevices?.getUserMedia === 'function'
            """
        case "/index.html": probe = "!document.querySelector('#startToday').disabled && !!document.querySelector('#grid button')"
        case "/guitar": probe = "!!document.querySelector('#total').textContent && !!document.querySelector('#tuner')"
        default: failed("Unexpected Studio page \(page)"); return
        }
        web.evaluateJavaScript(probe) { result, error in
            if let error { self.failed(error.localizedDescription); return }
            guard (result as? Bool) == true else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { self.checkPage() }
                return
            }
            print("Studio page passed. \(page)")
            if page == "/studio" {
                self.web.evaluateJavaScript("""
                    document.querySelector('#studioBackup').click();
                    document.querySelector('#backupDownload').click();
                    """) { _, error in if let error { self.failed(error.localizedDescription) } }
            } else if page == "/index.html" { self.showGuitar() }
            else { self.finishCheck(true) }
        }
    }

    private func finishCheck(_ success: Bool) {
        result = success ? 0 : 1
        if service.isRunning { stop() } else { exit(1) }
    }
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = Studio()
    application.setActivationPolicy(smoke ? .accessory : .regular)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
