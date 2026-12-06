import XCTest
@testable import SolanaSmartBotCore

final class APIOriginValidationTests: XCTestCase {
    func testAcceptsHTTPSOrigin() throws {
        let url = try APIClient.validatedBaseURL(raw: "https://api.example.com")
        XCTAssertEqual(url.scheme, "https")
        XCTAssertEqual(url.host, "api.example.com")
        XCTAssertTrue(url.path.isEmpty || url.path == "/")
    }

    func testTrimsSurroundingWhitespace() throws {
        let url = try APIClient.validatedBaseURL(raw: "  https://api.example.com/  ")
        XCTAssertEqual(url.host, "api.example.com")
    }

    func testRejectsMissingConfiguration() {
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: nil))
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: ""))
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "   "))
    }

    func testRejectsNonHTTPSSchemes() {
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "http://api.example.com"))
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "ftp://api.example.com"))
    }

    func testRejectsPathsBeyondOrigin() {
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "https://api.example.com/v1"))
    }

    func testRejectsCredentialsQueryAndFragment() {
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "https://user:pass@api.example.com"))
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "https://api.example.com?token=secret"))
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "https://api.example.com#fragment"))
    }

    func testRejectsURLWithoutHost() {
        XCTAssertThrowsError(try APIClient.validatedBaseURL(raw: "https:///"))
    }
}
