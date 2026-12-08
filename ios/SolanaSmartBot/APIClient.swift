import Foundation
import CoreFoundation

enum APIClientError: LocalizedError {
    case invalidConfiguration
    case invalidResponse
    case server(status: Int, message: String)

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration:
            return "API ـی ئەپ ڕێک نەخراوە. SOLANA_BOT_API_BASE_URL پێویستە بە HTTPS دیاری بکرێت."
        case .invalidResponse:
            return "وەڵامی سێرڤەر نادروستە."
        case let .server(status, message):
            return message.isEmpty ? "هەڵەی سێرڤەر (\(status))." : message
        }
    }
}

struct LoginResponse {
    let token: String?
    let challengeID: String?
}

final class APIClient {
    // Dashboard/login/logout responses are small JSON envelopes. Bound the
    // streamed body so a faulty or compromised API origin cannot make the app
    // buffer an unbounded response before JSON parsing.
    static let maximumResponseBytes = 16 * 1024
    private let baseURL: URL
    private let session: URLSession
    // Retain the delegate for the lifetime of the session.
    private let redirectDelegate: RejectRedirectsDelegate

    static func validatedBaseURL(raw: String?) throws -> URL {
        guard
            let raw,
            let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
            url.scheme?.lowercased() == "https",
            url.host != nil,
            url.user == nil,
            url.password == nil,
            url.query == nil,
            url.fragment == nil,
            url.path.isEmpty || url.path == "/"
        else {
            throw APIClientError.invalidConfiguration
        }
        return url
    }

    // Validate metadata before consuming the body, but never rely on
    // Content-Length alone: the streamed byte counter below is authoritative.
    static func validateResponseMetadata(contentType: String?, contentLength: String?) throws {
        guard let contentType else { throw APIClientError.invalidResponse }
        let mediaType = contentType.split(separator: ";", maxSplits: 1)
            .first?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        guard mediaType == "application/json" else {
            throw APIClientError.invalidResponse
        }

        if let contentLength {
            let value = contentLength.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !value.isEmpty,
                  value.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }),
                  let length = Int(value),
                  length <= maximumResponseBytes else {
                throw APIClientError.invalidResponse
            }
        }
    }

    static func appendResponseByte(_ byte: UInt8, to data: inout Data) throws {
        guard data.count < maximumResponseBytes else {
            throw APIClientError.invalidResponse
        }
        data.append(byte)
    }

    static func validatedSessionToken(_ rawToken: String?) throws -> String {
        guard let rawToken else { throw APIClientError.invalidResponse }
        let token = rawToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else { throw APIClientError.invalidResponse }
        return token
    }

    static func parseLoginResponse(_ json: [String: Any]) throws -> LoginResponse {
        let challengeField = json["challengeId"]
        let tokenField = json["token"]
        let mfaField = json["mfaRequired"]

        var mfaRequired = false
        if let mfaField {
            guard let value = mfaField as? NSNumber,
                  CFGetTypeID(value) == CFBooleanGetTypeID() else {
                throw APIClientError.invalidResponse
            }
            mfaRequired = value.boolValue
        }

        if mfaRequired {
            guard tokenField == nil,
                  let challenge = challengeField as? String,
                  !challenge.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw APIClientError.invalidResponse
            }
            return LoginResponse(token: nil, challengeID: challenge)
        }

        guard challengeField == nil else { throw APIClientError.invalidResponse }
        return LoginResponse(token: try validatedSessionToken(tokenField as? String), challengeID: nil)
    }

    init() throws {
        let raw = Bundle.main.object(forInfoDictionaryKey: "SOLANA_BOT_API_BASE_URL") as? String
        self.baseURL = try Self.validatedBaseURL(raw: raw)

        // The API authenticates with a short-lived Bearer token in Keychain.
        // Avoid persisting cookies or cached authenticated responses on disk.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData

        // Never forward credentials through an HTTP redirect. The API origin
        // must answer the requested endpoint directly; 3xx responses fail closed.
        let delegate = RejectRedirectsDelegate()
        self.redirectDelegate = delegate
        self.session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }

    func login(password: String) async throws -> LoginResponse {
        let data = try await send(
            path: "api/login",
            method: "POST",
            body: ["password": password],
            token: nil
        )
        let json = try decodeObject(data)
        return try Self.parseLoginResponse(json)
    }

    func verifyMFA(challengeID: String, code: String) async throws -> String {
        let data = try await send(
            path: "api/login/totp",
            method: "POST",
            body: ["challengeId": challengeID, "code": code],
            token: nil
        )
        return try Self.validatedSessionToken(try decodeObject(data)["token"] as? String)
    }

    func paperState(token: String) async throws -> PaperTradingSummary {
        // Fetch only the aggregate dashboard fields; never download trade rows
        // or token-scan details into the iOS client.
        let data = try await send(path: "api/state/summary", method: "GET", body: nil, token: token)
        let object = try decodeObject(data)
        guard
            let balance = object["balance"] as? NSNumber,
            balance.doubleValue.isFinite,
            balance.doubleValue >= 0,
            CFGetTypeID(balance) != CFBooleanGetTypeID(),
            let tradeCountValue = object["tradeCount"] as? NSNumber,
            CFGetTypeID(tradeCountValue) != CFBooleanGetTypeID(),
            tradeCountValue.doubleValue.isFinite,
            tradeCountValue.doubleValue >= 0,
            tradeCountValue.doubleValue <= 500,
            tradeCountValue.doubleValue == Double(tradeCountValue.intValue),
            let autoEnabledValue = object["autoEnabled"] as? NSNumber,
            CFGetTypeID(autoEnabledValue) == CFBooleanGetTypeID(),
            let pausedValue = object["paused"] as? NSNumber,
            CFGetTypeID(pausedValue) == CFBooleanGetTypeID()
        else {
            throw APIClientError.invalidResponse
        }
        return PaperTradingSummary(
            balance: balance.doubleValue,
            tradeCount: tradeCountValue.intValue,
            autoEnabled: autoEnabledValue.boolValue,
            paused: pausedValue.boolValue,
            updatedAt: object["updatedAt"] as? String
        )
    }

    func logout(token: String) async throws {
        _ = try await send(path: "api/logout", method: "POST", body: [:], token: token)
    }

    private func send(path: String, method: String, body: [String: Any]?, token: String?) async throws -> Data {
        let url = baseURL.appending(path: path)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 20
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIClientError.invalidResponse }
        try Self.validateResponseMetadata(
            contentType: http.value(forHTTPHeaderField: "Content-Type"),
            contentLength: http.value(forHTTPHeaderField: "Content-Length")
        )

        var data = Data()
        for try await byte in bytes {
            try Self.appendResponseByte(byte, to: &data)
        }

        guard (200..<300).contains(http.statusCode) else {
            let message = (try? decodeObject(data)["error"] as? String) ?? ""
            throw APIClientError.server(status: http.statusCode, message: message)
        }
        return data
    }

    private func decodeObject(_ data: Data) throws -> [String: Any] {
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIClientError.invalidResponse
        }
        return object
    }
}

private final class RejectRedirectsDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

struct PaperTradingSummary {
    let balance: Double
    let tradeCount: Int
    let autoEnabled: Bool
    let paused: Bool
    let updatedAt: String?
}
