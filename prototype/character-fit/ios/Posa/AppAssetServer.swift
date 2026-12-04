import Foundation
import Network

/// A stable loopback origin keeps storage, modules, workers and WASM on the same
/// web origin. Only packaged files are served; device actions use the WebKit bridge.
final class AppAssetServer {
    static let shared = AppAssetServer()
    static let origin = URL(string: "http://127.0.0.1:37851/")!
    private let queue = DispatchQueue(label: "com.posa.assets")
    private var listener: NWListener?
    private var ready = false
    private var waiting: [(Bool) -> Void] = []
    private var root: URL?

    static func owns(_ url: URL) -> Bool {
        url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
    }

    func start(_ completion: @escaping (Bool) -> Void) {
        queue.async {
            if self.ready { return DispatchQueue.main.async { completion(true) } }
            self.waiting.append(completion)
            guard self.listener == nil else { return }
            guard let root = Bundle.main.resourceURL?.appendingPathComponent("PosaWeb"),
                  FileManager.default.fileExists(atPath: root.appendingPathComponent("index.html").path),
                  let port = NWEndpoint.Port(rawValue: 37851) else { return self.notify(false) }
            self.root = root.resolvingSymlinksInPath().standardizedFileURL
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
            do {
                let listener = try NWListener(using: parameters, on: port)
                self.listener = listener
                listener.newConnectionHandler = { [weak self] connection in
                    guard let self else { return connection.cancel() }
                    connection.start(queue: self.queue)
                    self.receive(connection, bytes: Data())
                    self.queue.asyncAfter(deadline: .now() + 30) { connection.cancel() }
                }
                listener.stateUpdateHandler = { [weak self] state in
                    switch state {
                    case .ready: self?.notify(true)
                    case .failed, .cancelled: self?.listener = nil; self?.notify(false)
                    default: break
                    }
                }
                listener.start(queue: self.queue)
            } catch { self.notify(false) }
        }
    }

    private func notify(_ didStart: Bool) {
        ready = didStart
        let callbacks = waiting
        waiting.removeAll()
        DispatchQueue.main.async { callbacks.forEach { $0(didStart) } }
    }

    private func receive(_ connection: NWConnection, bytes: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, ended, error in
            guard let self, error == nil else { return connection.cancel() }
            var header = bytes
            if let data { header.append(data) }
            guard header.count <= 16384 else { return self.respond(connection, code: "431 Request Header Fields Too Large") }
            if let end = header.range(of: Data("\r\n\r\n".utf8)) {
                guard let text = String(data: header.prefix(upTo: end.lowerBound), encoding: .utf8)
                else { return self.respond(connection, code: "400 Bad Request") }
                self.serve(connection, header: text)
            } else if ended {
                connection.cancel()
            } else {
                self.receive(connection, bytes: header)
            }
        }
    }

    private func serve(_ connection: NWConnection, header: String) {
        let lines = header.components(separatedBy: "\r\n")
        let request = lines[0].split(separator: " ")
        let hosts = lines.dropFirst().filter { $0.lowercased().hasPrefix("host:") }
        guard request.count == 3, hosts.count == 1,
              hosts[0].dropFirst(5).trimmingCharacters(in: .whitespaces) == "127.0.0.1:37851"
        else { return respond(connection, code: "400 Bad Request") }
        guard request[0] == "GET" || request[0] == "HEAD" else { return respond(connection, code: "405 Method Not Allowed") }
        let rawPath = request[1].split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0]
        guard let path = rawPath.removingPercentEncoding, path.hasPrefix("/"),
              !path.contains("\\"), !path.contains("\0"), let root
        else { return respond(connection, code: "400 Bad Request") }
        let parts = path.split(separator: "/")
        guard !parts.contains(where: { $0 == "." || $0 == ".." }) else { return respond(connection, code: "404 Not Found") }
        let file = root.appendingPathComponent(parts.isEmpty ? "index.html" : parts.joined(separator: "/"))
            .resolvingSymlinksInPath().standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"),
              let size = (try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])).flatMap({ $0.isRegularFile == true ? $0.fileSize : nil })
        else { return respond(connection, code: "404 Not Found") }
        let types = ["html": "text/html; charset=utf-8", "js": "text/javascript", "mjs": "text/javascript",
                     "json": "application/json", "css": "text/css", "wasm": "application/wasm",
                     "glb": "model/gltf-binary", "png": "image/png", "webp": "image/webp",
                     "jpg": "image/jpeg", "jpeg": "image/jpeg", "woff2": "font/woff2"]
        let mime = types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let head = request[0] == "HEAD"
        if head { return respond(connection, code: "200 OK", mime: mime, length: size) }
        guard let handle = try? FileHandle(forReadingFrom: file) else { return respond(connection, code: "404 Not Found") }
        respond(connection, code: "200 OK", mime: mime, length: size, handle: handle)
    }

    private func respond(_ connection: NWConnection, code: String, mime: String = "text/plain", length: Int = 0, handle: FileHandle? = nil) {
        let header = "HTTP/1.1 \(code)\r\nContent-Type: \(mime)\r\nContent-Length: \(length)\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\nX-Frame-Options: SAMEORIGIN\r\n\r\n"
        connection.send(content: Data(header.utf8), completion: .contentProcessed { [weak self] error in
            guard let self, error == nil else { try? handle?.close(); return connection.cancel() }
            guard let handle else { return self.finish(connection) }
            self.sendFile(handle, connection: connection)
        })
    }

    private func sendFile(_ handle: FileHandle, connection: NWConnection) {
        guard let chunk = try? handle.read(upToCount: 128 * 1024), !chunk.isEmpty else {
            try? handle.close()
            return finish(connection)
        }
        connection.send(content: chunk, completion: .contentProcessed { [weak self] error in
            guard let self, error == nil else { try? handle.close(); return connection.cancel() }
            self.sendFile(handle, connection: connection)
        })
    }

    private func finish(_ connection: NWConnection) {
        connection.send(content: nil, contentContext: .finalMessage, isComplete: true,
                        completion: .contentProcessed { _ in connection.cancel() })
    }
}
