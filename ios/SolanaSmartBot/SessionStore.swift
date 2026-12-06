import Foundation
import Combine

@MainActor
final class SessionStore: ObservableObject {
    @Published private(set) var summary: PaperTradingSummary?
    @Published private(set) var isAuthenticated = false
    @Published private(set) var isLoading = false
    @Published private(set) var challengeID: String?
    @Published var errorMessage: String?

    private var token: String?
    private var client: APIClient?

    init() {
        do {
            client = try APIClient()
            if let saved = KeychainStore.readToken(), !saved.isEmpty {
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
            if let challenge = result.challengeID {
                challengeID = challenge
            } else if let token = result.token {
                try await establishSession(token)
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
            if let apiError = error as? APIClientError,
               case .server(status: 401, message: _) = apiError {
                self.token = nil
                summary = nil
                isAuthenticated = false
                KeychainStore.deleteToken()
            }
            errorMessage = error.localizedDescription
        }
    }

    func signOut() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }

        // Clear device access immediately, even if the service is unreachable.
        // Server-side revocation is attempted separately and may still need retry.
        let tokenToRevoke = token
        token = nil
        summary = nil
        isAuthenticated = false
        challengeID = nil
        KeychainStore.deleteToken()
        errorMessage = nil

        do {
            if let tokenToRevoke, let client {
                try await client.logout(token: tokenToRevoke)
            }
        } catch {
            errorMessage = "لە ئامێرەکە چوونەدەرەوە سەرکەوتوو بوو، بەڵام پشتڕاستکردنەوەی هەڵوەشاندنەوەی session لە سێرڤەر سەرکەوتوو نەبوو. \(error.localizedDescription)"
        }
    }

    private func establishSession(_ newToken: String) async throws {
        guard let client else { throw APIClientError.invalidConfiguration }
        let fetchedSummary = try await client.paperState(token: newToken)
        try KeychainStore.saveToken(newToken)
        token = newToken
        summary = fetchedSummary
        isAuthenticated = true
        errorMessage = nil
    }
}
