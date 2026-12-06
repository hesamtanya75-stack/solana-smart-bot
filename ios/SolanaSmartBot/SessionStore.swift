import Foundation
import Combine

protocol SessionAPI {
    func login(password: String) async throws -> LoginResponse
    func verifyMFA(challengeID: String, code: String) async throws -> String
    func paperState(token: String) async throws -> PaperTradingSummary
    func logout(token: String) async throws
}

extension APIClient: SessionAPI {}

@MainActor
final class SessionStore: ObservableObject {
    @Published private(set) var summary: PaperTradingSummary?
    @Published private(set) var isAuthenticated = false
    @Published private(set) var isLoading = false
    @Published private(set) var challengeID: String?
    @Published var errorMessage: String?

    private var token: String?
    private var client: SessionAPI?
    private let keychain: SessionTokenStore

    init(client injectedClient: SessionAPI? = nil, keychain: SessionTokenStore = KeychainStore()) {
        self.keychain = keychain
        do {
            if let injectedClient {
                client = injectedClient
            } else {
                client = try APIClient()
            }
            if let saved = try keychain.readToken(), !saved.isEmpty {
                token = saved
                Task { await refresh() }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    var needsMFA: Bool { challengeID != nil }

    func signIn(password: String) async {
        guard !isLoading else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            guard let client else { throw APIClientError.invalidConfiguration }
            let result = try await client.login(password: password)
            let challenge = result.challengeID?.trimmingCharacters(in: .whitespacesAndNewlines)
            let sessionToken = result.token?.trimmingCharacters(in: .whitespacesAndNewlines)
            let hasChallenge = challenge.map { !$0.isEmpty } ?? false
            let hasToken = sessionToken.map { !$0.isEmpty } ?? false

            // A login response must contain exactly one valid next step:
            // either an MFA challenge or a session token, never both/neither.
            guard hasChallenge != hasToken else {
                throw APIClientError.invalidResponse
            }

            if hasChallenge, let challenge {
                challengeID = challenge
            } else if let sessionToken {
                try await establishSession(sessionToken)
            } else {
                throw APIClientError.invalidResponse
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func verifyMFA(code: String) async {
        guard !isLoading, let challengeID else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            guard let client else { throw APIClientError.invalidConfiguration }
            let newToken = try await client.verifyMFA(challengeID: challengeID, code: code)
            self.challengeID = nil
            try await establishSession(newToken)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func cancelMFA() {
        challengeID = nil
        errorMessage = nil
    }

    func refresh() async {
        guard !isLoading, let token, let client else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            summary = try await client.paperState(token: token)
            isAuthenticated = true
        } catch {
            summary = nil
            if let apiError = error as? APIClientError,
               case .server(status: 401, message: _) = apiError {
                self.token = nil
                isAuthenticated = false
                do {
                    try keychain.deleteToken()
                } catch {
                    errorMessage = "Session لە سێرڤەر ڕەتکرایەوە، بەڵام سڕینەوەی Token لە Keychain سەرکەوتوو نەبوو. \(error.localizedDescription)"
                    return
                }
            }
            errorMessage = error.localizedDescription
        }
    }

    func signOut() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }

        let tokenToRevoke = token
        token = nil
        summary = nil
        isAuthenticated = false
        challengeID = nil
        errorMessage = nil

        var localDeletionMessage: String?
        do {
            try keychain.deleteToken()
        } catch {
            localDeletionMessage = "سڕینەوەی Token لە Keychain سەرکەوتوو نەبوو؛ لەوانەیە دوای داخستن و کردنەوەی ئەپ هێشتا هەبێت. \(error.localizedDescription)"
        }

        var serverRevocationMessage: String?
        do {
            if let tokenToRevoke, let client {
                try await client.logout(token: tokenToRevoke)
            }
        } catch {
            serverRevocationMessage = "هەڵوەشاندنەوەی session لە سێرڤەر پشتڕاست نەکرایەوە. \(error.localizedDescription)"
        }

        let messages = [localDeletionMessage, serverRevocationMessage].compactMap { $0 }
        if !messages.isEmpty {
            errorMessage = messages.joined(separator: " ")
        }
    }

    private func establishSession(_ newToken: String) async throws {
        guard let client else { throw APIClientError.invalidConfiguration }
        let fetchedSummary = try await client.paperState(token: newToken)
        try keychain.saveToken(newToken)
        token = newToken
        summary = fetchedSummary
        isAuthenticated = true
        errorMessage = nil
    }
}
