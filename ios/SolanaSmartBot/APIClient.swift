import Foundation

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
    private let baseURL: URL

    init() throws {
        guard
            let raw = Bundle.main.object(forInfoDictionaryKey: "SOLANA_BOT_API_BASE_URL") as? String,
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
        self.baseURL = url
    }

    func login(password: String) async throws -> LoginResponse {
        let data = try await send(
            path: "api/login",
            method: "POST",
            body: ["password": password],
            token: nil
        )
        let json = try decodeObject(data)
        let challenge = json["challengeId"] as? String
        let token = json["token"] as? String
        if json["mfaRequired"] as? Bool == true {
            guard let challenge, !challenge.isEmpty else { throw APIClientError.invalidResponse }
            return LoginResponse(token: nil, challengeID: challenge)
        }
        guard let token, !token.isEmpty else { throw APIClientError.invalidResponse }
        return LoginResponse(token: token, challengeID: nil)
    }

    func verifyMFA(challengeID: String, code: String) async throws -> String {
        let data = try await send(
            path: "api/login/totp",
            method: "POST",
            body: ["challengeId": challengeID, "code": code],
            token: nil
        )
        guard let token = try decodeObject(data)["token"] as? String, !token.isEmpty else {
            throw APIClientError.invalidResponse
        }
        return token
    }

    func paperState(token: String) async throws -> PaperTradingSummary {
        let data = try await send(path: "api/state", method: "GET", body: nil, token: token)
        let object = try decodeObject(data)
        guard let balance = object["balance"] as? NSNumber, balance.doubleValue.isFinite,
              let trades = object["trades"] as? [Any] else {
            throw APIClientError.invalidResponse
        }
        return PaperTradingSummary(
            balance: balance.doubleValue,
            tradeCount: trades.count,
            autoEnabled: object["autoEnabled"] as? Bool ?? false,
            paused: object["paused"] as? Bool ?? true,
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
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIClientError.invalidResponse }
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

struct PaperTradingSummary {
    let balance: Double
    let tradeCount: Int
    let autoEnabled: Bool
    let paused: Bool
    let updatedAt: String?
}
