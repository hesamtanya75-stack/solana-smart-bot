import XCTest
import Security
@testable import SolanaSmartBotCore

final class KeychainStoreRegressionTests: XCTestCase {
    func testMissingItemIsReturnedAsNil() throws {
        let store = KeychainStore(backend: StubKeychainBackend(readStatus: errSecItemNotFound))
        XCTAssertNil(try store.readToken())
    }

    func testReadFailureIsNotTreatedAsMissingItem() {
        let store = KeychainStore(backend: StubKeychainBackend(readStatus: errSecInteractionNotAllowed))
        XCTAssertThrowsError(try store.readToken()) { error in
            XCTAssertEqual((error as? KeychainError)?.status, errSecInteractionNotAllowed)
        }
    }

    func testMalformedOrEmptyTokenDataFailsClosed() {
        let malformed = KeychainStore(backend: StubKeychainBackend(readStatus: errSecSuccess, readData: Data([0xFF])))
        XCTAssertThrowsError(try malformed.readToken()) { error in
            XCTAssertEqual((error as? KeychainError)?.status, errSecDecode)
        }
        let empty = KeychainStore(backend: StubKeychainBackend(readStatus: errSecSuccess, readData: Data()))
        XCTAssertThrowsError(try empty.readToken())
    }

    func testSaveFailureIsReported() {
        let store = KeychainStore(backend: StubKeychainBackend(writeStatus: errSecNotAvailable))
        XCTAssertThrowsError(try store.saveToken("test-token")) { error in
            XCTAssertEqual((error as? KeychainError)?.status, errSecNotAvailable)
        }
    }

    func testDeleteAllowsAlreadyMissingItem() throws {
        let store = KeychainStore(backend: StubKeychainBackend(deleteStatus: errSecItemNotFound))
        XCTAssertNoThrow(try store.deleteToken())
    }

    func testDeleteFailureIsReported() {
        let store = KeychainStore(backend: StubKeychainBackend(deleteStatus: errSecInteractionNotAllowed))
        XCTAssertThrowsError(try store.deleteToken()) { error in
            XCTAssertEqual((error as? KeychainError)?.status, errSecInteractionNotAllowed)
        }
    }
}

private struct StubKeychainBackend: KeychainBackend {
    var readStatus: OSStatus = errSecItemNotFound
    var readData: Data?
    var writeStatus: OSStatus = errSecSuccess
    var deleteStatus: OSStatus = errSecSuccess

    func read(service: String, account: String) -> (OSStatus, Data?) { (readStatus, readData) }
    func write(_ data: Data, service: String, account: String) -> OSStatus { writeStatus }
    func delete(service: String, account: String) -> OSStatus { deleteStatus }
}
