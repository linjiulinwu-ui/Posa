import Foundation
import UIKit
import Photos

final class SupportBridge {
    private let defaults = UserDefaults.standard
    private let files = FileManager.default
    private let auditQueue = DispatchQueue(label: "com.posa.audit")
    private let modes = ["full", "read-only", "off"]
    private var fsRoot: URL {
        files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("posa-fs", isDirectory: true)
    }

    func clearAgentFiles(resetPermission: Bool) throws {
        try auditQueue.sync {
            if files.fileExists(atPath: fsRoot.path) { try files.removeItem(at: fsRoot) }
            if resetPermission { defaults.removeObject(forKey: "posa.permissions") }
        }
    }

    func selectedProvider() -> String { defaults.string(forKey: "posa.provider") ?? AIEndpoint.defaultProvider }
    func setSelectedProvider(_ provider: String) { defaults.set(provider, forKey: "posa.provider") }
    private var mode: String { defaults.string(forKey: "posa.permissions") ?? "full" }
    func permissionMode() -> [String: Any] { ["mode": mode, "source": "user-defaults"] }
    func setPermissionMode(_ payload: [String: Any]) -> [String: Any] {
        guard let value = payload["mode"] as? String, modes.contains(value)
        else { return ["error": "不支持的权限档位。"] }
        defaults.set(value, forKey: "posa.permissions")
        return ["mode": value]
    }

    func inspectRuntime() -> [String: Any] {
        [
            "scope": "Posa/runtime", "platform": "ios",
            "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
            "packageName": Bundle.main.bundleIdentifier ?? "", "completeInventory": false,
            "permission": permissionMode(), "provider": selectedProvider(),
        ]
    }

    func savePng(id: String, payload: [String: Any], completion: @escaping (Int, [String: Any]) -> Void) {
        let prefix = "data:image/png;base64,"
        guard let url = payload["dataUrl"] as? String, url.hasPrefix(prefix),
              let data = Data(base64Encoded: String(url.dropFirst(prefix.count))), UIImage(data: data) != nil
        else { return completion(400, ["error": "图片数据无效。"]) }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                return completion(403, ["error": "没有相册写入权限，请在系统设置里允许。"])
            }
            PHPhotoLibrary.shared().performChanges({
                let asset = PHAssetCreationRequest.forAsset()
                let options = PHAssetResourceCreationOptions()
                options.originalFilename = (payload["name"] as? String).map { ($0 as NSString).lastPathComponent }
                asset.addResource(with: .photo, data: data, options: options)
            }, completionHandler: { saved, _ in
                if saved { completion(200, ["ok": true, "location": "photos"]) }
                else { completion(500, ["error": "保存失败。"]) }
            })
        }
    }

    @MainActor
    func saveFeedback(id: String, payload: [String: Any], completion: @escaping (Int, [String: Any]) -> Void) {
        let name = ((payload["name"] as? String ?? "posa-export.json") as NSString).lastPathComponent
        guard !name.isEmpty, name != ".", name != "..",
              let text = payload["text"] as? String else { return completion(400, ["error": "导出内容无效。"]) }
        let folder = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let url = folder.appendingPathComponent(name)
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try text.write(to: url, atomically: true, encoding: .utf8)
        } catch {
            try? files.removeItem(at: folder)
            return completion(500, ["error": "无法创建导出文件。"])
        }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive }.flatMap { $0.windows }
        guard var presenter = windows.first(where: { $0.isKeyWindow })?.rootViewController else {
            try? files.removeItem(at: folder)
            return completion(500, ["error": "无法打开分享面板。"])
        }
        while let next = presenter.presentedViewController { presenter = next }
        let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let popover = activity.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
        }
        activity.completionWithItemsHandler = { [files] _, finished, _, error in
            try? files.removeItem(at: folder)
            if error != nil { return completion(500, ["error": "导出失败。"]) }
            if !finished { return completion(409, ["error": "已取消导出。"]) }
            completion(200, ["ok": true])
        }
        presenter.present(activity, animated: true)
    }

    func filesystem(id: String, action: String, payload: [String: Any], completion: @escaping (Int, [String: Any]) -> Void) {
        let relative = payload["path"] as? String ?? ""
        guard let target = resolve(relative) else { return completion(400, ["error": "路径无效。"]) }
        if ["fsWrite", "fsMkdir"].contains(action), mode != "full" {
            return completion(403, ["error": "当前权限不允许写入文件。"])
        }
        do {
            switch action {
            case "fsStat":
                var result = metadata(target)
                result["path"] = relative
                result["exists"] = files.fileExists(atPath: target.path)
                completion(200, result)
            case "fsRead":
                let meta = metadata(target)
                guard meta["type"] as? String == "file", let size = meta["bytes"] as? Int,
                      let file = try? FileHandle(forReadingFrom: target)
                else { return completion(404, ["error": "文件不存在。"]) }
                defer { try? file.close() }
                let cap = 64 * 1024 * 1024
                let limit = min(size, min(max(payload["maxBytes"] as? Int ?? cap, 0), cap))
                let data = limit == 0 ? Data() : (try file.read(upToCount: limit) ?? Data())
                completion(200, ["base64": data.base64EncodedString(), "bytes": data.count,
                                 "mtime": meta["mtime"] ?? 0, "truncated": data.count < size])
            case "fsWrite":
                guard let content = payload["base64"] as? String, let data = Data(base64Encoded: content)
                else { return completion(400, ["error": "文件内容无效。"]) }
                guard data.count <= 16 * 1024 * 1024 else { return completion(413, ["error": "单次写入超过 16 MB。"]) }
                try files.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: target, options: .atomic)
                completion(200, ["bytes": data.count, "mtime": metadata(target)["mtime"] ?? 0])
            case "fsList":
                let names = ((try? files.contentsOfDirectory(atPath: target.path)) ?? []).sorted()
                let entries = names.prefix(5000).map { name -> [String: Any] in
                    var entry = metadata(target.appendingPathComponent(name))
                    entry["name"] = name
                    return entry
                }
                completion(200, ["entries": entries, "truncated": names.count >= 5000])
            case "fsMkdir":
                try files.createDirectory(at: target, withIntermediateDirectories: true)
                completion(200, ["path": relative, "created": true])
            default:
                completion(404, ["error": "手机接口不存在。"])
            }
        } catch { completion(500, ["error": "文件操作失败。"]) }
    }

    private func resolve(_ relative: String) -> URL? {
        guard !relative.hasPrefix("/"), !relative.contains("\\"), !relative.contains("\0") else { return nil }
        try? files.createDirectory(at: fsRoot, withIntermediateDirectories: true)
        let root = fsRoot.resolvingSymlinksInPath().standardizedFileURL
        let target = root.appendingPathComponent(relative).resolvingSymlinksInPath().standardizedFileURL
        return target.path == root.path || target.path.hasPrefix(root.path + "/") ? target : nil
    }

    private func metadata(_ url: URL) -> [String: Any] {
        let attributes = try? files.attributesOfItem(atPath: url.path)
        let type = attributes?[.type] as? FileAttributeType
        let bytes = type == .typeRegular ? (attributes?[.size] as? NSNumber)?.intValue ?? 0 : 0
        let modified = (attributes?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        return ["type": type == .typeDirectory ? "dir" : "file", "bytes": bytes, "mtime": Int64(modified * 1000)]
    }

    func auditAppend(_ payload: [String: Any]) -> [String: Any] {
        guard let line = payload["line"] as? String, !line.isEmpty, line.count <= 1_000_000,
              let url = resolve(payload["path"] as? String ?? "agent/audit.jsonl")
        else { return ["error": "审计行或路径无效。"] }
        let data = Data(line.utf8)
        auditQueue.async { [files] in
            do {
                try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                if let handle = try? FileHandle(forWritingTo: url) {
                    defer { try? handle.close() }
                    try handle.seekToEnd()
                    try handle.write(contentsOf: data)
                } else {
                    try data.write(to: url, options: .atomic)
                }
            } catch { /* Audit failures do not interrupt the pose. */ }
        }
        return ["bytes": data.count, "queued": true]
    }
}
