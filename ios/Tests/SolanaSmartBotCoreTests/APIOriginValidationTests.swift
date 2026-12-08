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

    func testAcceptsJSONContentTypeWithCharsetAndBoundedLength() throws {
        XCTAssertNoThrow(try APIClient.validateResponseMetadata(
            contentType: "application/json; charset=utf-8",
            contentLength: "128"
        ))
    }

    func testRejectsMissingOrNonJSONContentType() {
        XCTAssertThrowsError(try APIClient.validateResponseMetadata(contentType: nil, contentLength: "10"))
        XCTAssertThrowsError(try APIClient.validateResponseMetadata(contentType: "text/html", contentLength: "10"))
        XCTAssertThrowsError(try APIClient.validateResponseMetadata(contentType: "application/problem+json", contentLength: "10"))
    }

    func testRejectsOversizedOrMalformedContentLength() {
        XCTAssertThrowsError(try APIClient.validateResponseMetadata(
            contentType: "application/json",
            contentLength: String(APIClient.maximumResponseBytes + 1)
        ))
        XCTAssertThrowsError(try APIClient.validateResponseMetadata(contentType: "application/json", contentLength: "-1"))
        XCTAssertThrowsError(try APIClient.validateResponseMetadata(contentType: "application/json", contentLength: "12x"))
        XCTAssertThrowsError(try APIClient.validateResponseMetadata(contentType: "application/json", contentLength: ""))
    }

    func testStreamedBodyAcceptsExactLimitAndRejectsNextByte() throws {
        var body = Data()
        for _ in 0..<APIClient.maximumResponseBytes {
            try APIClient.appendResponseByte(0x20, to: &body)
        }
        XCTAssertEqual(body.count, APIClient.maximumResponseBytes)
        XCTAssertThrowsError(try APIClient.appendResponseByte(0x20, to: &body))
        XCTAssertEqual(body.count, APIClient.maximumResponseBytes, "The over-limit byte must not be appended.")
    }
    func testSessionTokenValidationTrimsAndRejectsWhitespace() throws {
        XCTAssertEqual(try APIClient.validatedSessionToken("  session-token\\n"), "session-token")
        XCTAssertThrowsError(try APIClient.validatedSessionToken(nil))
        XCTAssertThrowsError(try APIClient.validatedSessionToken(""))
        XCTAssertThrowsError(try APIClient.validatedSessionToken("   \\n  "))
    }

    func testLoginResponseAcceptsExactlyOneValidNextStep() throws {
        let passwordLogin = try APIClient.parseLoginResponse(["token": "session-token"])
        XCTAssertEqual(passwordLogin.token, "session-token")
        XCTAssertNil(passwordLogin.challengeID)

        let mfaLogin = try APIClient.parseLoginResponse([
            "mfaRequired": true,
            "challengeId": "challenge-123"
        ])
        XCTAssertNil(mfaLogin.token)
        XCTAssertEqual(mfaLogin.challengeID, "challenge-123")
    }

    func testLoginResponseRejectsContradictoryTokenAndMFAChallenge() {
        XCTAssertThrowsError(try APIClient.parseLoginResponse([
            "mfaRequired": true,
            "challengeId": "challenge-123",
            "token": "unexpected-session-token"
        ]))
        XCTAssertThrowsError(try APIClient.parseLoginResponse([
            "mfaRequired": false,
            "challengeId": "unexpected-challenge",
            "token": "session-token"
        ]))
    }

    func testLoginResponseRejectsMissingOrMalformedNextStep() {
        XCTAssertThrowsError(try APIClient.parseLoginResponse(["mfaRequired": true]))
        XCTAssertThrowsError(try APIClient.parseLoginResponse([
            "mfaRequired": true,
            "challengeId": "   "
        ]))
        XCTAssertThrowsError(try APIClient.parseLoginResponse([
            "challengeId": "challenge-without-mfa-flag"
        ]))
        XCTAssertThrowsError(try APIClient.parseLoginResponse([
            "mfaRequired": "true",
            "token": "session-token"
        ]))
        XCTAssertThrowsError(try APIClient.parseLoginResponse([:]))
    }

}
