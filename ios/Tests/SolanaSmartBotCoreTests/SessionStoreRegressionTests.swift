import XCTest
@testable import SolanaSmartBotCore

@MainActor
final class SessionStoreRegressionTests: XCTestCase {
    func testPasswordLoginPersistsOnlyReturnedSessionToken() async {
        let api = StubSessionAPI(loginResult: LoginResponse(token: "session-token", challengeID: nil))
        let keychain = StubTokenStore()
        let store = SessionStore(client: api, keychain: keychain)

        await store.signIn(password: "never-persist-this-password")

        XCTAssertTrue(store.isAuthenticated)
        XCTAssertEqual(store.summary?.tradeCount, 3)
        XCTAssertEqual(keychain.savedToken, "session-token")
        XCTAssertNil(keychain.savedPassword)
    }

    func testMFAChallengeCompletesAndPersistsToken() async {
        let api = StubSessionAPI(loginResult: LoginResponse(token: nil, challengeID: "challenge-1"))
        let keychain = StubTokenStore()
        let store = SessionStore(client: api, keychain: keychain)

        await store.signIn(password: "password")
        XCTAssertTrue(store.needsMFA)
        XCTAssertFalse(store.isAuthenticated)
        XCTAssertNil(keychain.savedToken, "A challenge response must not persist a session token before MFA succeeds.")

        await store.verifyMFA(code: "123456")
        XCTAssertFalse(store.needsMFA)
        XCTAssertTrue(store.isAuthenticated)
        XCTAssertEqual(keychain.savedToken, "mfa-session-token")
    }

    func testLoginResponseWithoutTokenOrChallengeFailsClosed() async {
        let api = StubSessionAPI(loginResult: LoginResponse(token: nil, challengeID: nil))
        let keychain = StubTokenStore()
        let store = SessionStore(client: api, keychain: keychain)

        await store.signIn(password: "password")

        XCTAssertFalse(store.isAuthenticated)
        XCTAssertFalse(store.needsMFA)
        XCTAssertNil(keychain.savedToken)
        XCTAssertNotNil(store.errorMessage)
    }

    func testLoginResponseWithBothTokenAndChallengeFailsClosed() async {
        let api = StubSessionAPI(loginResult: LoginResponse(token: "unexpected-token", challengeID: "challenge-1"))
        let keychain = StubTokenStore()
        let store = SessionStore(client: api, keychain: keychain)

        await store.signIn(password: "password")

        XCTAssertFalse(store.isAuthenticated)
        XCTAssertFalse(store.needsMFA)
        XCTAssertNil(keychain.savedToken)
        XCTAssertNotNil(store.errorMessage)
    }

    func testRefreshFailureClearsPreviouslyDisplayedSummary() async {
        let api = StubSessionAPI(loginResult: LoginResponse(token: "session-token", challengeID: nil))
        let keychain = StubTokenStore()
        let store = SessionStore(client: api, keychain: keychain)
        await store.signIn(password: "password")
        XCTAssertNotNil(store.summary)

        api.nextPaperStateError = APIClientError.server(status: 503, message: "unavailable")
        await store.refresh()

        XCTAssertNil(store.summary)
        XCTAssertFalse(store.isLoading)
        XCTAssertNotNil(store.errorMessage)
    }

    func testUnauthorizedRefreshClearsSessionAndDeletesToken() async {
        let api = StubSessionAPI(loginResult: LoginResponse(token: "session-token", challengeID: nil))
        let keychain = StubTokenStore()
        let store = SessionStore(client: api, keychain: keychain)
        await store.signIn(password: "password")

        api.nextPaperStateError = APIClientError.server(status: 401, message: "unauthorized")
        await store.refresh()

        XCTAssertFalse(store.isAuthenticated)
        XCTAssertNil(keychain.savedToken)
        XCTAssertNil(store.summary)
    }

    func testSignOutClearsLocalSessionAndRequestsServerRevocation() async {
        let api = StubSessionAPI(loginResult: LoginResponse(token: "session-token", challengeID: nil))
        let keychain = StubTokenStore()
        let store = SessionStore(client: api, keychain: keychain)
        await store.signIn(password: "password")

        await store.signOut()

        XCTAssertFalse(store.isAuthenticated)
        XCTAssertNil(store.summary)
        XCTAssertNil(keychain.savedToken)
        XCTAssertEqual(api.revokedToken, "session-token")
    }

    func testKeychainReadFailurePreventsSilentAuthentication() {
        let keychain = StubTokenStore()
        keychain.readError = KeychainError(status: -25308)
        let store = SessionStore(client: StubSessionAPI(), keychain: keychain)

        XCTAssertFalse(store.isAuthenticated)
        XCTAssertNotNil(store.errorMessage)
    }
}

@MainActor
private final class StubSessionAPI: SessionAPI {
    var loginResult = LoginResponse(token: nil, challengeID: nil)
    var nextPaperStateError: Error?
    var revokedToken: String?

    init(loginResult: LoginResponse = LoginResponse(token: nil, challengeID: nil)) {
        self.loginResult = loginResult
    }

    func login(password: String) async throws -> LoginResponse { loginResult }
    func verifyMFA(challengeID: String, code: String) async throws -> String { "mfa-session-token" }

    func paperState(token: String) async throws -> PaperTradingSummary {
        if let error = nextPaperStateError {
            nextPaperStateError = nil
            throw error
        }
        return PaperTradingSummary(balance: 12.5, tradeCount: 3, autoEnabled: false, paused: true, updatedAt: nil)
    }

    func logout(token: String) async throws { revokedToken = token }
}

@MainActor
private final class StubTokenStore: SessionTokenStore {
    var savedToken: String?
    var savedPassword: String?
    var readError: Error?

    func readToken() throws -> String? {
        if let readError { throw readError }
        return savedToken
    }
    func saveToken(_ token: String) throws { savedToken = token }
    func deleteToken() throws { savedToken = nil }
}
