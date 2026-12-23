import Cocoa
import WebKit

/// The renderer can talk only to the loopback service started for this window.
/// It has no native bridge for commands, paths, environment variables or credentials.
@MainActor
final class Workbench: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1220, height: 820),
                                  styleMask: [.titled, .closable, .resizable, .miniaturizable],
                                  backing: .buffered, defer: false)
    private let web = WKWebView()
    private let title = NSTextField(labelWithString: "Opening Imbra")
    private let message = NSTextField(wrappingLabelWithString: "Starting your local workbench…")
    private let spinner = NSProgressIndicator()
    private let service = Process()
    private var origin: URL?
    private var pending = Data()
    private var diagnostics = Data()
    private var quitting = false
    private var stopped = false
    private struct Export {
        let temporary: URL
        let destination: URL
        let replace: Bool
    }
    private var exports = [ObjectIdentifier: Export]()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let bar = NSMenu()
        func menu(_ name: String, _ actions: [(String, Selector, String)]) {
            let section = NSMenu(title: name)
            for (label, action, key) in actions {
                section.addItem(withTitle: label, action: action, keyEquivalent: key)
            }
            let item = bar.addItem(withTitle: name, action: nil, keyEquivalent: "")
            item.submenu = section
        }
        menu("Imbra", [("About Imbra", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
                       ("Hide Imbra", #selector(NSApplication.hide(_:)), "h"),
                       ("Quit Imbra", #selector(NSApplication.terminate(_:)), "q")])
        menu("Edit", [("Undo", Selector(("undo:")), "z"), ("Redo", Selector(("redo:")), "Z"),
                      ("Cut", #selector(NSText.cut(_:)), "x"), ("Copy", #selector(NSText.copy(_:)), "c"),
                      ("Paste", #selector(NSText.paste(_:)), "v"), ("Select All", #selector(NSText.selectAll(_:)), "a")])
        menu("Window", [("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
                        ("Zoom", #selector(NSWindow.performZoom(_:)), ""),
                        ("Close", #selector(NSWindow.performClose(_:)), "w")])
        NSApp.mainMenu = bar
        window.title = "Imbra"
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 660, height: 480)
        window.setFrameAutosaveName("Workbench")
        window.center()
        title.font = .systemFont(ofSize: 22, weight: .semibold)
        message.textColor = .secondaryLabelColor
        message.alignment = .center
        message.maximumNumberOfLines = 8
        spinner.style = .spinning
        spinner.startAnimation(nil)
        let status = NSStackView(views: [spinner, title, message])
        status.orientation = .vertical
        status.alignment = .centerX
        status.spacing = 12
        let content = window.contentView!
        for view in [status, web] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
        }
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: content.centerYAnchor),
            message.widthAnchor.constraint(equalToConstant: 470),
            web.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            web.topAnchor.constraint(equalTo: content.topAnchor),
            web.bottomAnchor.constraint(equalTo: content.bottomAnchor)
        ])
        web.isHidden = true
        web.navigationDelegate = self
        web.uiDelegate = self
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        launch()
    }

    private func fail(_ text: String) {
        guard !quitting, !stopped else { return }
        stopped = true
        web.stopLoading()
        web.isHidden = true
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        title.stringValue = "Imbra couldn’t open the workbench"
        message.stringValue = text
        if service.isRunning { service.interrupt() }
    }

    private func read(_ pipe: Pipe, errors: Bool) {
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            guard !bytes.isEmpty else { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async {
                guard let self, !self.quitting, !self.stopped else { return }
                if errors {
                    self.diagnostics.append(bytes)
                    self.diagnostics = self.diagnostics.suffix(4096)
                } else if self.origin == nil {
                    self.consume(bytes)
                }
            }
        }
    }

    private func launch() {
        let files = FileManager.default
        guard let kit = Bundle.main.resourceURL?.appendingPathComponent("Imbra"),
              files.isReadableFile(atPath: kit.appendingPathComponent("launch.py").path) else {
            return fail("The local launcher is missing. Reinstall Imbra and try again.")
        }
        let internalPython = kit.appendingPathComponent(".venv/bin/python")
        let runtime = files.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Imbra/0.2.1/.venv/bin/python")
        let python = files.isExecutableFile(atPath: internalPython.path) ? internalPython : runtime
        guard files.isExecutableFile(atPath: python.path) else {
            return fail("The local Python environment is missing. Complete the Imbra runtime setup and reopen the app.")
        }
        service.executableURL = python
        service.currentDirectoryURL = kit
        service.arguments = ["-IB", kit.appendingPathComponent("launch.py").path, "--no-browser"]
        let allowed = ["HOME", "PATH", "TMPDIR", "LANG", "IMBRA_HOME", "IMBRA_LEAN", "IMBRA_WRITER_MODEL",
                       "IMBRA_BROWSER_NODE", "IMBRA_PLAYWRIGHT_MODULE", "IMBRA_BROWSER_EXECUTABLE", "IMBRA_AGENT_S_PYTHON"]
        service.environment = ProcessInfo.processInfo.environment.filter { allowed.contains($0.key) }
        service.standardInput = FileHandle.nullDevice
        let output = Pipe(), errors = Pipe()
        service.standardOutput = output
        service.standardError = errors
        read(output, errors: false)
        read(errors, errors: true)
        service.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                guard let self else { return }
                if self.quitting {
                    NSApp.reply(toApplicationShouldTerminate: true)
                } else {
                    let last = String(decoding: self.diagnostics, as: UTF8.self)
                        .split(separator: "\n").last.map(String.init)
                    self.fail(last ?? "The local service stopped (exit \(process.terminationStatus)). Reopen Imbra to try again.")
                }
            }
        }
        do { try service.run() }
        catch { return fail("The local runtime could not start. " + error.localizedDescription) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) { [weak self] in
            guard let self, self.origin == nil else { return }
            self.fail("The local service took too long to start. Check the installation and reopen Imbra.")
        }
    }

    private func consume(_ bytes: Data) {
        pending.append(bytes)
        while let end = pending.firstIndex(of: 10) {
            let line = String(decoding: pending[..<end], as: UTF8.self)
            pending.removeSubrange(...end)
            let marker = "IMBRA_READY "
            guard line.hasPrefix(marker) else { continue }
            let raw = String(line.dropFirst(marker.count))
            guard let url = URL(string: raw), let port = url.port, (1...65535).contains(port),
                  raw == "http://127.0.0.1:\(port)/" else {
                return fail("The launcher returned an invalid local address.")
            }
            origin = url
            return open(url, port: port)
        }
        if pending.count > 65536 { fail("The launcher returned an invalid startup message.") }
    }

    private func open(_ url: URL, port: Int) {
        // Navigation delegates alone do not cover subresource requests.
        let rules = #"""
        [{"trigger":{"url-filter":"^https?://"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^wss?://"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^http://127\\.0\\.0\\.1:\#(port)/"},"action":{"type":"ignore-previous-rules"}}]
        """#
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "ImbraLocal", encodedContentRuleList: rules) {
            [weak self] list, error in
            guard let self, !self.stopped, !self.quitting else { return }
            guard let list else { return self.fail(error?.localizedDescription ?? "Couldn’t restrict web access.") }
            self.web.configuration.userContentController.add(list)
            self.web.load(URLRequest(url: url))
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard service.isRunning else { return .terminateNow }
        if !quitting {
            quitting = true
            web.stopLoading()
            service.interrupt()
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
                if let self, self.service.isRunning { self.service.terminate() }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
                if let self, self.service.isRunning { kill(self.service.processIdentifier, SIGKILL) }
            }
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        for file in exports.values { try? FileManager.default.removeItem(at: file.temporary.deletingLastPathComponent()) }
    }

    private func allowed(_ url: URL?) -> Bool {
        guard let origin, let url, !stopped, !quitting else { return false }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port == origin.port
            && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if let origin, action.shouldPerformDownload, let url,
           allowed(url) || url.absoluteString.hasPrefix("blob:" + origin.absoluteString) {
            decisionHandler(.download)
        } else if allowed(url), action.targetFrame != nil {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated { alert("Only this local workbench can open in Imbra.") }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard allowed(response.response.url) else { return decisionHandler(.cancel) }
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
        let save = !response.canShowMIMEType || disposition?.lowercased().hasPrefix("attachment") == true
        decisionHandler(save ? .download : .allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !stopped, !quitting else { return }
        spinner.stopAnimation(nil)
        web.isHidden = false
        window.makeFirstResponder(web)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled && web.isHidden { fail(error.localizedDescription) }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { fail(error.localizedDescription) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if !stopped, service.isRunning { web.reload() }
    }

    private func alert(_ text: String) {
        if quitting { return }
        let warning = NSAlert()
        warning.messageText = text
        warning.beginSheetModal(for: window)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard allowed(frame.request.url) else { return completionHandler(nil) }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage text: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let dialog = NSAlert()
        dialog.messageText = text
        dialog.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage text: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let dialog = NSAlert()
        dialog.messageText = text
        dialog.addButton(withTitle: "OK")
        dialog.addButton(withTitle: "Cancel")
        dialog.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let dialog = NSAlert()
        dialog.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        field.stringValue = defaultText ?? ""
        dialog.accessoryView = field
        dialog.addButton(withTitle: "OK")
        dialog.addButton(withTitle: "Cancel")
        dialog.window.initialFirstResponder = field
        dialog.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(allowed(request.url) ? .allow : .cancel)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        let name = (suggestedFilename as NSString).lastPathComponent
        panel.nameFieldStringValue = name.isEmpty || name.hasPrefix(".") ? "Imbra export" : name
        panel.beginSheetModal(for: window) { [weak self] choice in
            guard let self, !self.quitting, choice == .OK, let target = panel.url else { return completionHandler(nil) }
            let files = FileManager.default
            do {
                // WebKit needs a fresh path. Replace a confirmed destination only after a complete download.
                let dir = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                        appropriateFor: target, create: true)
                let temporary = dir.appendingPathComponent("export")
                self.exports[ObjectIdentifier(download)] = Export(temporary: temporary, destination: target,
                                                                 replace: files.fileExists(atPath: target.path))
                completionHandler(temporary)
            } catch {
                completionHandler(nil)
                self.alert(error.localizedDescription)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = exports.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let files = FileManager.default
        defer { try? files.removeItem(at: file.temporary.deletingLastPathComponent()) }
        do {
            if file.replace {
                _ = try files.replaceItemAt(file.destination, withItemAt: file.temporary)
            } else {
                try files.moveItem(at: file.temporary, to: file.destination)
            }
        } catch { alert("Couldn’t save the export. " + error.localizedDescription) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = exports.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.temporary.deletingLastPathComponent())
        }
        if (error as NSError).code != NSURLErrorCancelled { alert(error.localizedDescription) }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let workbench = Workbench()
    app.setActivationPolicy(.regular)
    app.delegate = workbench
    withExtendedLifetime(workbench) { app.run() }
}
