import Foundation

final class UpstreamClient {
    enum UpstreamError: LocalizedError {
        case invalidRequest, invalidResponse, responseTooLarge
        case http(Int)

        var statusCode: Int {
            if case .http(let code) = self { return code }
            return 502
        }

        var errorDescription: String? {
            switch self {
            case .invalidRequest: return "请求地址或内容无效。"
            case .invalidResponse: return "服务返回的数据无法读取。"
            case .responseTooLarge: return "服务返回的数据过大。"
            case .http(let code): return "API 请求失败（HTTP \(code)）。"
            }
        }
    }

    // A provider redirect cannot forward the credential or the user's prompt.
    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 600
        return URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    }()

    private func request(_ endpoint: String, key: String, body: [String: Any]?, timeout: TimeInterval) throws -> URLRequest {
        guard let url = URL(string: endpoint), url.scheme == "https" else { throw UpstreamError.invalidRequest }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        if let body {
            let data = try JSONSerialization.data(withJSONObject: body)
            guard data.count <= 2_200_000 else { throw UpstreamError.invalidRequest }
            request.httpMethod = "POST"
            request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func status(_ response: URLResponse) throws {
        guard let code = (response as? HTTPURLResponse)?.statusCode else { throw UpstreamError.invalidResponse }
        guard (200..<300).contains(code) else { throw UpstreamError.http(code) }
    }

    @discardableResult
    private func json(endpoint: String, key: String, body: [String: Any]?, timeout: TimeInterval, limit: Int,
                      completion: @escaping (Result<[String: Any], Error>) -> Void) -> () -> Void {
        let task = Task {
            do {
                let request = try request(endpoint, key: key, body: body, timeout: timeout)
                let (bytes, response) = try await session.bytes(for: request)
                try status(response)
                var data = Data()
                for try await byte in bytes {
                    guard data.count < limit else { throw UpstreamError.responseTooLarge }
                    data.append(byte)
                }
                guard let parsed = try JSONSerialization.jsonObject(with: data) as? [String: Any]
                else { throw UpstreamError.invalidResponse }
                completion(.success(parsed))
            } catch { completion(.failure(error)) }
        }
        return { task.cancel() }
    }

    @discardableResult
    func send(provider: String, endpoint: String, key: String, body: [String: Any],
              completion: @escaping (Result<[String: Any], Error>) -> Void) -> () -> Void {
        let webTool = endpoint.hasPrefix("https://api.deepseek.com/v1/tools/")
        return json(endpoint: endpoint, key: key, body: body, timeout: webTool ? 15 : 90,
                    limit: webTool ? 2_000_000 : 1_000_000, completion: completion)
    }

    func models(provider: String, endpoint: String, key: String,
                completion: @escaping (Result<[String: Any], Error>) -> Void) -> () -> Void {
        json(endpoint: endpoint, key: key, body: nil, timeout: 15, limit: 1_000_000, completion: completion)
    }

    func sendStream(provider: String, endpoint: String, key: String, body: [String: Any],
                    onChunk: @escaping (String) -> Void,
                    completion: @escaping (Result<Void, Error>) -> Void) -> () -> Void {
        let task = Task {
            do {
                var request = try request(endpoint, key: key, body: body, timeout: 30)
                request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                let (bytes, response) = try await session.bytes(for: request)
                try status(response)
                var line = Data()
                for try await byte in bytes {
                    guard line.count < 1_000_000 else { throw UpstreamError.responseTooLarge }
                    line.append(byte)
                    if byte == 10 {
                        onChunk(String(decoding: line, as: UTF8.self))
                        line.removeAll(keepingCapacity: true)
                    }
                }
                if !line.isEmpty { onChunk(String(decoding: line, as: UTF8.self)) }
                completion(.success(()))
            } catch { completion(.failure(error)) }
        }
        return { task.cancel() }
    }
}
