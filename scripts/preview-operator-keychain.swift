import Foundation
import Security
import LocalAuthentication

let service = "deepside-preview-operator-prj_2CRnpPDWhD11h4qCPxVZKECqkoZX"
let arguments = CommandLine.arguments
guard arguments.count == 2, ["read", "store"].contains(arguments[1]) else { exit(2) }
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: NSUserName(),
    kSecAttrSynchronizable as String: false
]
if arguments[1] == "store" {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let value = String(data: data, encoding: .utf8), value.count >= 32, value.count <= 4096,
          value.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { exit(2) }
    let attributes: [String: Any] = [kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
    let result = SecItemAdd(query.merging(attributes) { _, value in value } as CFDictionary, nil)
    let status = result == errSecDuplicateItem ? SecItemUpdate(query as CFDictionary, attributes as CFDictionary) : result
    guard status == errSecSuccess else { exit(1) }
} else {
    var result: CFTypeRef?
    let context = LAContext()
    context.interactionNotAllowed = true
    let read = query.merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
        kSecUseAuthenticationContext as String: context]) { _, value in value }
    guard SecItemCopyMatching(read as CFDictionary, &result) == errSecSuccess,
          let data = result as? Data else { exit(1) }
    FileHandle.standardOutput.write(data)
}