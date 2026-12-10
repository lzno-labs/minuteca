// SPDX-License-Identifier: MPL-2.0
import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var auth: AuthService
    @EnvironmentObject private var lock: AppLock
    @EnvironmentObject private var uploads: UploadService
    @EnvironmentObject private var recorder: RecorderService
    @Environment(\.dismiss) private var dismiss
    @State private var confirmSignOut = false
    @State private var confirmDelete = false
    @State private var typedEmail = ""
    @State private var deleting = false
    @State private var deleteProblem: LocalizedStringResource?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Link(destination: auth.server) {
                        Label("settings.openWeb", systemImage: "safari")
                    }
                } footer: {
                    Text("settings.webHint")
                }
                Section {
                    Toggle("settings.faceId", isOn: $lock.enabled)
                }
                Section {
                    LabeledContent("settings.account", value: auth.email)
                    LabeledContent("settings.server", value: auth.server.host ?? "")
                    Button("settings.signOut", role: .destructive) { confirmSignOut = true }
                } footer: {
                    Text("settings.signOutHint")
                }
                Section {
                    Text("settings.privacy").font(.footnote).foregroundStyle(.secondary)
                    if let terms = auth.info?.termsUrl {
                        Link(destination: terms) { Label("settings.terms", systemImage: "doc.text") }
                    }
                    if let privacy = auth.info?.privacyUrl {
                        Link(destination: privacy) { Label("settings.privacyNotice", systemImage: "hand.raised") }
                    }
                }
                // App Store guideline 5.1.1: an app that creates accounts lets people delete them (ADR 0010).
                Section {
                    Button(role: .destructive) {
                        typedEmail = ""
                        deleteProblem = nil
                        confirmDelete = true
                    } label: {
                        HStack {
                            Text("settings.deleteAccount")
                            if deleting { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(deleting || recorder.isActive)
                    if let deleteProblem { Text(deleteProblem).foregroundStyle(.red) }
                } footer: {
                    if recorder.isActive { Text("settings.deleteWhileRecording") } else { Text("settings.deleteHint") }
                }
            }
            .task { await auth.loadInfo() }
            .navigationTitle("settings.title")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("common.done") { dismiss() } } }
            .alert("settings.deleteTitle", isPresented: $confirmDelete) {
                TextField("settings.deleteEmail", text: $typedEmail)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("settings.deleteAccount", role: .destructive) {
                    deleting = true
                    Task {
                        deleteProblem = await auth.deleteAccount(confirming: typedEmail)
                        deleting = false
                        if deleteProblem == nil { dismiss() }
                    }
                }
                Button("common.cancel", role: .cancel) {}
            } message: {
                Text("settings.deleteMessage \(auth.email)")
            }
            .confirmationDialog("settings.signOutConfirm", isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button("settings.signOut", role: .destructive) {
                    Task {
                        await auth.signOut()
                        dismiss()
                    }
                }
            }
        }
    }
}
