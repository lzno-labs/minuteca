// SPDX-License-Identifier: MPL-2.0
import CryptoKit
import Foundation
import MinutecaKit
import Security

/// Sign in with an email link, like the web, plus a secret that never leaves the iPhone
/// (docs/adr/0010-open-signup.md): the app keeps a random verifier and sends only its SHA-256.
/// The link opens the web page, which hands the token to the app through minuteca://acceso.
/// The same email has a code, for when it was read on another device. Only this app, holding
/// the verifier, can trade either for a session.
@MainActor
final class AuthService: ObservableObject {
    static let shared = AuthService()

    @Published private(set) var token: String? = Keychain.load(.sessionToken)
    @Published var email: String = UserDefaults.standard.string(forKey: "email") ?? ""
    @Published var server: URL = AuthService.savedServer()
    @Published private(set) var linkSent = false
    @Published var problem: LocalizedStringResource?
    /// Sign-up mode and legal links of the server, when it answered.
    @Published private(set) var info: ServerInfo?

    var signedIn: Bool { token != nil }
    var api: API { API(server: server) }

    static func savedServer() -> URL {
        if let s = UserDefaults.standard.string(forKey: "server"), let url = ServerAddress.parse(s) { return url }
        let fromPlist = Bundle.main.object(forInfoDictionaryKey: "MinutecaServerURL") as? String ?? ""
        return ServerAddress.parse(fromPlist) ?? URL(string: "https://minuteca.lzno.app")!
    }

    func setServer(_ text: String) -> Bool {
        guard let url = ServerAddress.parse(text) else { return false }
        server = url
        UserDefaults.standard.set(url.absoluteString, forKey: "server")
        info = nil
        Task { await loadInfo() }
        return true
    }

    func loadInfo() async {
        guard let (data, response) = try? await URLSession.shared.data(for: api.info()),
              (response as? HTTPURLResponse)?.statusCode == 200
        else { return }
        info = ServerInfo.parse(data)
    }

    func requestLink() async {
        problem = nil
        let address = email.trimmingCharacters(in: .whitespaces).lowercased()
        guard EmailAddress.isPlausible(address) else {
            problem = "signin.invalidEmail"
            return
        }
        UserDefaults.standard.set(address, forKey: "email")
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let verifier = Base64URL.encode(Data(bytes))
        let challenge = Base64URL.encode(Data(SHA256.hash(data: Data(verifier.utf8))))
        Keychain.save(verifier, as: .pendingVerifier)
        do {
            let (_, response) = try await URLSession.shared.data(for: api.signInLink(email: address, challenge: challenge))
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 200 { linkSent = true } else { problem = status == 429 ? "signin.tooMany" : "signin.failed" }
        } catch {
            problem = "signin.offline"
        }
    }

    /// minuteca://acceso?t=… opened from the sign-in page.
    func handle(_ url: URL) async {
        guard let linkToken = SignInLink.token(from: url) else {
            problem = "signin.badLink"
            return
        }
        guard let verifier = Keychain.load(.pendingVerifier) else {
            problem = "signin.otherDevice"
            return
        }
        do {
            let (data, response) = try await URLSession.shared.data(for: api.appToken(linkToken: linkToken, verifier: verifier))
            guard (response as? HTTPURLResponse)?.statusCode == 200, let session = Self.session(in: data) else {
                problem = "signin.expired"
                return
            }
            finish(session)
        } catch {
            problem = "signin.offline"
        }
    }

    /// The code from the email, typed in the app.
    func signIn(code typed: String) async {
        problem = nil
        guard let code = SignInCode.normalize(typed) else {
            problem = "signin.codeInvalid"
            return
        }
        guard let verifier = Keychain.load(.pendingVerifier) else {
            problem = "signin.expired"
            return
        }
        let address = email.trimmingCharacters(in: .whitespaces).lowercased()
        do {
            let (data, response) = try await URLSession.shared.data(for: api.signInWithCode(email: address, code: code, verifier: verifier))
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200, let session = Self.session(in: data) else {
                problem = status == 429 ? "signin.tooMany" : status == 403 ? "signin.notAllowed" : "signin.codeInvalid"
                return
            }
            finish(session)
        } catch {
            problem = "signin.offline"
        }
    }

    private static func session(in data: Data) -> String? {
        (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["token"] as? String
    }

    private func finish(_ session: String) {
        Keychain.save(session, as: .sessionToken)
        Keychain.delete(.pendingVerifier)
        token = session
        linkSent = false
        problem = nil
        UploadService.shared.uploadPending()
    }

    func cancelLink() {
        linkSent = false
        Keychain.delete(.pendingVerifier)
    }

    /// Ends the session on the server too. Recordings not yet uploaded stay on the iPhone.
    func signOut() async {
        if let token { _ = try? await URLSession.shared.data(for: api.signOut(token: token)) }
        forget()
    }

    /// Deletes the account on the server, then everything of it on this iPhone: the session and
    /// the recordings, uploaded or not (App Store guideline 5.1.1). Returns why it failed, if it did.
    func deleteAccount(confirming typed: String) async -> LocalizedStringResource? {
        guard let token else { return "settings.deleteFailed" }
        let address = typed.trimmingCharacters(in: .whitespaces).lowercased()
        guard address == email.lowercased() else { return "settings.deleteMismatch" }
        do {
            let (_, response) = try await URLSession.shared.data(for: api.deleteAccount(email: address, token: token))
            switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
            case 200: break
            case 401:
                // Nothing was deleted: the session had ended. Signing in again lets them try.
                forget()
                return "settings.deleteSignIn"
            default: return "settings.deleteFailed"
            }
        } catch {
            return "signin.offline"
        }
        await UploadService.shared.deleteAll()
        forget()
        return nil
    }

    /// The server said the session is no longer valid.
    func forget() {
        Keychain.delete(.sessionToken)
        token = nil
    }
}
