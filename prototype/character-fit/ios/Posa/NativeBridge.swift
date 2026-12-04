import Foundation
import WebKit

/// 原生桥契约（与 Android MainActivity.java 一一对应，改一处必须改两处）
///
/// 页面 → 原生：window.FigureNative.request(id, action, payloadJSON)
/// 原生 → 页面：window.dispatchEvent(new CustomEvent('posa-native-result',{detail:{id,status,data}}))
/// 原生 → 页面（流式）：new CustomEvent('posa-native-chunk',{detail:{id,chunk}})
///
/// action 全集（JS 侧会调用的）：
///   status / settings / completion / completionStream / models /
///   savePng / saveFeedback / inspectRuntime / webSearch / webFetch /
///   permissionMode / setPermissionMode / fsStat / fsRead / fsWrite / fsList / fsMkdir /
///   auditAppend / cancel
///
/// 响应约定：成功 status 200；业务失败 4xx/5xx，data 里放 {error: "…"}。
enum BridgeConstants {
    static let handlerName = "posaNative"
    static let resultEvent = "posa-native-result"
    static let chunkEvent = "posa-native-chunk"
    static let bootstrap = """
    (() => {
      if (location.origin !== 'http://127.0.0.1:37851') return;
      window.FigureNative = Object.freeze({
        request(id, action, payload) {
          window.webkit.messageHandlers.posaNative.postMessage({ id, action, payload });
        }
      });
    })();
    """
}

final class NativeBridge: NSObject, WKScriptMessageHandler {
    weak var controller: WebViewController?
    private let keys = KeychainStore()
    private let upstream = UpstreamClient()
    private let support = SupportBridge()
    private let fileQueue = DispatchQueue(label: "com.posa.native-files")
    /// 正在进行的请求：id → 取消句柄
    private var active: [String: () -> Void] = [:]
    private let lock = NSLock()

    func attach(_ controller: WebViewController) { self.controller = controller }

    // MARK: JS 调用入口
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == BridgeConstants.handlerName,
              message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, AppAssetServer.owns(url),
              let body = message.body as? [String: Any],
              let id = body["id"] as? String,
              let action = body["action"] as? String else { return }
        let raw = body["payload"] as? String ?? "{}"
        let limit = action == "fsWrite" ? 24_000_000 : 17_000_000
        guard raw.utf8.count <= limit else { return complete(id, 413, ["error": "请求内容过大。"]) }
        let payload = raw.data(using: .utf8)
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        handle(id: id, action: action, payload: payload)
    }

    private func handle(id: String, action: String, payload: [String: Any]) {
        switch action {
        case "status":
            complete(id, 200, statusPayload())
        case "settings":
            settings(id: id, payload: payload)
        case "aiReportStatus":
            complete(id, 200, ["available": false])
        case "submitAiReport":
            complete(id, 503, ["error": "reporting_unavailable"])
        case "completion":
            completion(id: id, payload: payload)
        case "completionStream":
            completionStream(id: id, payload: payload)
        case "models":
            models(id: id, payload: payload)
        case "webSearch":
            webTool(id: id, payload: payload, path: "/tools/search")
        case "webFetch":
            webTool(id: id, payload: payload, path: "/tools/fetch")
        case "savePng":
            support.savePng(id: id, payload: payload) { [weak self] status, data in self?.complete(id, status, data) }
        case "saveFeedback":
            DispatchQueue.main.async { [weak self] in
                self?.support.saveFeedback(id: id, payload: payload) { [weak self] status, data in self?.complete(id, status, data) }
            }
        case "inspectRuntime":
            complete(id, 200, support.inspectRuntime())
        case "permissionMode":
            complete(id, 200, support.permissionMode())
        case "setPermissionMode":
            let data = support.setPermissionMode(payload)
            complete(id, data["error"] == nil ? 200 : 400, data)
        case "fsStat", "fsRead", "fsWrite", "fsList", "fsMkdir":
            fileQueue.async { [weak self] in
                self?.support.filesystem(id: id, action: action, payload: payload) { [weak self] status, data in
                    self?.complete(id, status, data)
                }
            }
        case "auditAppend":
            fileQueue.async { [weak self] in
                guard let self else { return }
                let data = self.support.auditAppend(payload)
                self.complete(id, data["error"] == nil ? 200 : 400, data)
            }
        case "clearAgentFiles":
            fileQueue.async { [weak self] in
                guard let self else { return }
                do {
                    let resetPermission = payload["resetPermission"] as? Bool == true
                    try self.support.clearAgentFiles(resetPermission: resetPermission)
                    self.complete(id, 200, ["ok": true, "permissionReset": resetPermission])
                } catch { self.complete(id, 500, ["error": "文件清理失败。"]) }
            }
        case "cancel":
            cancelRequest(id)
            complete(id, 200, ["cancelled": true])
        default:
            complete(id, 404, ["error": "手机接口不存在。"])
        }
    }

    // MARK: 状态与 Key
    private func statusPayload() -> [String: Any] {
        let provider = support.selectedProvider()
        var result: [String: Any] = ["provider": provider]
        let configured = keys.hasKey(provider)
        result["configured"] = configured
        result["keyPersisted"] = configured
        result["keyEncrypted"] = true
        if keys.needsReset(provider) { result["keyReset"] = true }
        return result
    }

    private func settings(id: String, payload: [String: Any]) {
        let provider = (payload["provider"] as? String) ?? support.selectedProvider()
        guard AIEndpoint.providers[provider] != nil else { return complete(id, 400, ["error": "服务不存在。"]) }
        if let supplied = payload["key"] as? String {
            let key = supplied.trimmingCharacters(in: .whitespacesAndNewlines)
            let valid = (8...512).contains(key.utf8.count) && key.utf8.allSatisfy { (33...126).contains($0) }
            guard key.isEmpty || valid else { return complete(id, 400, ["error": "API Key 格式无效。"]) }
            let saved = key.isEmpty ? keys.deleteKey(provider) : keys.saveKey(provider, key)
            guard saved else { return complete(id, 500, ["error": "无法更新 API Key。"]) }
        }
        support.setSelectedProvider(provider)
        complete(id, 200, statusPayload())
    }

    // MARK: 上游调用
    private func completion(id: String, payload: [String: Any]) {
        let provider = (payload["provider"] as? String) ?? support.selectedProvider()
        let body = (payload["body"] as? [String: Any]) ?? [:]
        guard let key = keys.key(for: provider) else {
            complete(id, 503, ["error": "请在设置中填写 API Key。"])
            return
        }
        guard provider == support.selectedProvider(), let endpoint = AIEndpoint.providers[provider] else {
            complete(id, 400, ["error": "服务不存在。"])
            return
        }
        var request = body
        request["stream"] = false
        let cancel = upstream.send(provider: provider, endpoint: endpoint.chat, key: key, body: request) { [weak self] result in
            switch result {
            case .success(let data): self?.complete(id, 200, data)
            case .failure(let error): self?.completeModelFailure(id, error)
            }
        }
        register(id: id, cancel: cancel)
    }

    private func completionStream(id: String, payload: [String: Any]) {
        let provider = (payload["provider"] as? String) ?? support.selectedProvider()
        let body = (payload["body"] as? [String: Any]) ?? [:]
        guard let key = keys.key(for: provider) else {
            complete(id, 503, ["error": "请在设置中填写 API Key。"])
            return
        }
        guard provider == support.selectedProvider(), let endpoint = AIEndpoint.providers[provider] else {
            complete(id, 400, ["error": "服务不存在。"])
            return
        }
        var request = body
        request["stream"] = true
        let cancel = upstream.sendStream(provider: provider, endpoint: endpoint.chat, key: key, body: request,
                                         onChunk: { [weak self] chunk in
            self?.emit(BridgeConstants.chunkEvent, ["id": id, "chunk": chunk])
        }) { [weak self] result in
            switch result {
            case .success: self?.complete(id, 200, [:])
            case .failure(let error): self?.completeModelFailure(id, error)
            }
        }
        register(id: id, cancel: cancel)
    }

    private func completeModelFailure(_ id: String, _ error: Error) {
        if let upstreamError = error as? UpstreamClient.UpstreamError, case .http(let code) = upstreamError {
            complete(id, 502, ["upstreamStatus": code])
        } else if (error as? URLError)?.code == .timedOut {
            complete(id, 504, ["errorCode": "modelTimeout"])
        } else {
            complete(id, 502, ["errorCode": "modelConnection"])
        }
    }

    private func models(id: String, payload: [String: Any]) {
        let provider = (payload["provider"] as? String) ?? support.selectedProvider()
        guard let endpoint = AIEndpoint.providers[provider] else {
            complete(id, 400, ["error": "服务不存在。"])
            return
        }
        guard let key = keys.key(for: provider) else {
            complete(id, 200, ["models": [String]()])
            return
        }
        let cancel = upstream.models(provider: provider, endpoint: endpoint.models, key: key) { [weak self] result in
            switch result {
            case .success(let data):
                let ids = (data["data"] as? [[String: Any]] ?? []).prefix(200).compactMap { $0["id"] as? String }
                self?.complete(id, 200, ["models": ids])
            case .failure: self?.complete(id, 200, ["models": [String]()])
            }
        }
        register(id: id, cancel: cancel)
    }

    private func webTool(id: String, payload: [String: Any], path: String) {
        let input: [String: Any]
        if path == "/tools/search" {
            let query = (payload["query"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !query.isEmpty, query.count <= 128 else { return complete(id, 400, ["error": "搜索词无效。"]) }
            var fields: [String: Any] = [
                "query": query, "count": min(50, max(1, payload["count"] as? Int ?? 10)),
                "need_content": payload["need_content"] as? Bool ?? false,
            ]
            if let question = payload["ori_question"] as? String, !question.isEmpty {
                fields["ori_question"] = String(question.prefix(128))
            }
            input = fields
        } else {
            let url = (payload["url"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard url.utf8.count <= 8192, let parts = URLComponents(string: url),
                  let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  let host = parts.host?.lowercased(), host.contains("."), !host.contains(":"),
                  parts.user == nil, parts.password == nil,
                  !host.hasSuffix(".localhost"), !host.hasSuffix(".local")
            else { return complete(id, 400, ["error": "不允许访问该网址。"]) }
            let octets = host.trimmingCharacters(in: CharacterSet(charactersIn: ".")).split(separator: ".").compactMap { Int($0) }
            if octets.count == 4 {
                let a = octets[0], b = octets[1]
                if a == 0 || a == 10 || a == 127 || a >= 224 || (a == 169 && b == 254) ||
                    (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168) ||
                    (a == 100 && (64...127).contains(b)) {
                    return complete(id, 400, ["error": "不允许访问本机、内网或云元数据地址。"])
                }
            }
            input = ["url": url]
        }
        guard let key = keys.key(for: "deepseek") else {
            complete(id, 503, ["error": "请在设置中填写 API Key。"])
            return
        }
        let cancel = upstream.send(provider: "deepseek", endpoint: "https://api.deepseek.com/v1" + path, key: key, body: input) { [weak self] result in
            switch result {
            case .success(let data): self?.complete(id, 200, data)
            case .failure(let error):
                let code = (error as? UpstreamClient.UpstreamError)?.statusCode ?? 502
                self?.complete(id, code, ["error": error.localizedDescription])
            }
        }
        register(id: id, cancel: cancel)
    }

    // MARK: 取消
    private func register(id: String, cancel: @escaping () -> Void) {
        lock.lock(); active[id] = cancel; lock.unlock()
    }

    private func cancelRequest(_ id: String) {
        lock.lock(); let cancel = active.removeValue(forKey: id); lock.unlock()
        cancel?()
    }

    // MARK: 回包
    private func complete(_ id: String, _ status: Int, _ data: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.lock.lock(); self.active.removeValue(forKey: id); self.lock.unlock()
            self.controller?.emit(BridgeConstants.resultEvent, ["id": id, "status": status, "data": data])
        }
    }

    private func emit(_ name: String, _ detail: [String: Any]) {
        DispatchQueue.main.async { [weak self] in self?.controller?.emit(name, detail) }
    }
}
