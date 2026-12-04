import Foundation
import Security
import CryptoKit

/// Key 存储：**只进 Keychain，明文不落盘、不进 WebView**。
///
/// 密文格式与 Android SecretBox 一致：enc1:<iv b64>:<tag b64>:<密文 b64>，
/// 对称密钥本身也存在 Keychain（iOS 没有 Android 那种系统 Keystore，但
/// 「密钥不可导出」这个性质可以等价达成：密钥条目用 kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly，
/// 设备备份里取不出来）。
///
/// 解不开就删掉并标记 needsReset —— **绝不回退成明文**（与 Android 行为一致）。
final class KeychainStore {
    private let service = "com.posa.app.keys"
    private let masterAccount = "posa.master.key"
    private let masterCache: NSLock = NSLock()
    private var masterKeyValue: SymmetricKey?
    /// 解不开过的服务商：界面据此提示用户重填
    private var resetProviders: Set<String> = []

    // MARK: 存储
    func hasKey(_ provider: String) -> Bool { key(for: provider) != nil }
    func needsReset(_ provider: String) -> Bool { resetProviders.contains(provider) }

    func key(for provider: String) -> String? {
        guard let raw = read(account: provider) else { return nil }
        if raw.hasPrefix("enc1:") {
            guard let plain = open(raw) else {
                // 解不开就删掉，绝不回退成明文。
                deleteKey(provider)
                resetProviders.insert(provider)
                return nil
            }
            return plain
        }
        // 旧版本留下的明文：首次读到就加密写回并覆盖。
        saveKey(provider, raw)
        return raw
    }

    @discardableResult
    func saveKey(_ provider: String, _ plain: String) -> Bool {
        guard let sealed = seal(plain), write(account: provider, value: sealed) else { return false }
        resetProviders.remove(provider)
        return true
    }

    @discardableResult
    func deleteKey(_ provider: String) -> Bool {
        let status = SecItemDelete(baseQuery(account: provider) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { return false }
        resetProviders.remove(provider)
        return true
    }

    // MARK: 加解密
    private func seal(_ plain: String) -> String? {
        guard let master = masterKey(create: true),
              let sealed = try? AES.GCM.seal(Data(plain.utf8), using: master) else { return nil }
        return "enc1:" + [Data(sealed.nonce), sealed.tag, sealed.ciphertext].map { $0.base64EncodedString() }.joined(separator: ":")
    }

    private func open(_ stored: String) -> String? {
        guard let master = masterKey() else { return nil }
        let parts = stored.dropFirst(5).split(separator: ":").map { Data(base64Encoded: String($0)) ?? Data() }
        guard parts.count == 3 else { return nil }
        let tag = parts[1]
        let ciphertext = parts[2]
        do {
            let nonce = try AES.GCM.Nonce(data: parts[0])
            let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
            let plain = try AES.GCM.open(box, using: master)
            return String(data: plain, encoding: .utf8)
        } catch {
            return nil
        }
    }

    /// 主密钥本身也只在 Keychain 里，取不出来就返回 nil（界面会报「无法解密」而不是假装没配 Key）。
    private func masterKey(create: Bool = false) -> SymmetricKey? {
        masterCache.lock()
        defer { masterCache.unlock() }
        if let cached = masterKeyValue { return cached }
        let key: SymmetricKey
        if let raw = read(account: masterAccount) {
            guard let data = Data(base64Encoded: raw), data.count == 32 else { return nil }
            key = SymmetricKey(data: data)
        } else {
            guard create else { return nil }
            key = SymmetricKey(size: .bits256)
            let encoded = key.withUnsafeBytes { Data($0).base64EncodedString() }
            guard write(account: masterAccount, value: encoded) else { return nil }
        }
        masterKeyValue = key
        return key
    }

    // MARK: Keychain 读写
    private func baseQuery(account: String) -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private func read(account: String) -> String? {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func write(account: String, value: String) -> Bool {
        let data = Data(value.utf8)
        let query = baseQuery(account: account)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            // ThisDeviceOnly：备份里取不出来，设备丢了 Key 也没了（用户重填即可）。
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var insert = query
            insert.merge(attributes) { current, _ in current }
            return SecItemAdd(insert as CFDictionary, nil) == errSecSuccess
        }
        return status == errSecSuccess
    }
}
