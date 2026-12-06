import Foundation
import Security

protocol SessionTokenStore {
    func readToken() throws -> String?
    func saveToken(_ token: String) throws
    func deleteToken() throws
}

protocol KeychainBackend {
    func read(service: String, account: String) -> (OSStatus, Data?)
    func write(_ data: Data, service: String, account: String) -> OSStatus
    func delete(service: String, account: String) -> OSStatus
}

struct SystemKeychainBackend: KeychainBackend {
    func read(service: String, account: String) -> (OSStatus, Data?) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return (status, result as? Data)
    }

    func write(_ data: Data, service: String, account: String) -> OSStatus {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        guard status == errSecItemNotFound else { return status }
        var insert = query
        attributes.forEach { insert[$0.key] = $0.value }
        return SecItemAdd(insert as CFDictionary, nil)
    }

    func delete(service: String, account: String) -> OSStatus {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        return SecItemDelete(query as CFDictionary)
    }
}

struct KeychainStore: SessionTokenStore {
    private static let service = "com.solanasmartbot.ios"
    private static let account = "worker-session-token"
    private let backend: KeychainBackend

    init(backend: KeychainBackend = SystemKeychainBackend()) {
        self.backend = backend
    }

    func readToken() throws -> String? {
        let (status, data) = backend.read(service: Self.service, account: Self.account)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
        guard let data,
              let token = String(data: data, encoding: .utf8),
              !token.isEmpty else {
            throw KeychainError(status: errSecDecode)
        }
        return token
    }

    func saveToken(_ token: String) throws {
        let status = backend.write(Data(token.utf8), service: Self.service, account: Self.account)
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    func deleteToken() throws {
        let status = backend.delete(service: Self.service, account: Self.account)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError(status: status)
        }
    }
}

struct KeychainError: LocalizedError {
    let status: OSStatus
    var errorDescription: String? { "پاراستنی session لە Keychain سەرکەوتوو نەبوو (\(status))." }
}
