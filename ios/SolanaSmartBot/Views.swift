import SwiftUI

struct RootView: View {
    @EnvironmentObject private var session: SessionStore

    var body: some View {
        Group {
            if session.isAuthenticated {
                DashboardView()
            } else {
                LoginView()
            }
        }
        .tint(.cyan)
    }
}

struct LoginView: View {
    @EnvironmentObject private var session: SessionStore
    @State private var password = ""
    @State private var code = ""
    @ScaledMetric(relativeTo: .largeTitle) private var logoSize = 54

    var body: some View {
        VStack(spacing: 22) {
            Spacer()
            Image(systemName: "shield.lefthalf.filled")
                .font(.system(size: logoSize))
                .foregroundStyle(.cyan)
                .accessibilityHidden(true)
            Text("Solana Smart Bot")
                .font(.largeTitle.bold())
            Text("چوونەژوورەوە بۆ داشبۆردی Paper Trading")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)

            if session.needsMFA {
                SecureField("کۆدی Authenticator یان Backup Code", text: $code)
                    .textContentType(.oneTimeCode)
                    .keyboardType(.asciiCapable)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                Button {
                    let submittedCode = code.trimmingCharacters(in: .whitespaces)
                    code = ""
                    Task { await session.verifyMFA(code: submittedCode) }
                } label: {
                    actionLabel("پشتڕاستکردنەوە")
                }
                .disabled(code.isEmpty || session.isLoading)
                Button("گەڕانەوە بۆ چوونەژوورەوە") { session.cancelMFA() }
                    .font(.footnote)
            } else {
                SecureField("وشەی نهێنی", text: $password)
                    .textContentType(.password)
                    .textFieldStyle(.roundedBorder)
                Button {
                    let submittedPassword = password
                    password = ""
                    Task { await session.signIn(password: submittedPassword) }
                } label: {
                    actionLabel("چوونەژوورەوە")
                }
                .disabled(password.isEmpty || session.isLoading)
            }

            if session.isLoading { ProgressView() }
            if let error = session.errorMessage {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            }
            Spacer()
            Text("تەنها دۆخی خوێندنەوەی Paper Trading. هیچ signing، swap یان مامەڵەی ڕاستەقینە لەم ئەپەدا نییە.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: 480)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.black.ignoresSafeArea())
    }

    private func actionLabel(_ title: String) -> some View {
        HStack {
            Spacer()
            if session.isLoading { ProgressView().tint(.black) }
            Text(title).fontWeight(.semibold)
            Spacer()
        }
        .padding()
        .foregroundStyle(.black)
        .background(Color.cyan, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct DashboardView: View {
    @EnvironmentObject private var session: SessionStore
    @ScaledMetric(relativeTo: .largeTitle) private var metricValueSize = 30

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    safetyBanner
                    if let summary = session.summary {
                        metric(title: "باڵانسی خەیاڵی", value: summary.balance.formatted(.currency(code: "USD")), detail: "Paper Trading · نەک باڵانسی وۆڵێت")
                        metric(title: "کۆی مامەڵەکان", value: "\(summary.tradeCount)", detail: "تۆماری خەیاڵی")
                        HStack(spacing: 12) {
                            statusCard(title: "خۆکار", value: summary.autoEnabled ? "چالاک" : "ناچالاک")
                            statusCard(title: "وەستان", value: summary.paused ? "وەستاوە" : "بەردەوامە")
                        }
                        if let updatedAt = summary.updatedAt, !updatedAt.isEmpty {
                            Text("دوایین نوێکردنەوە: \(updatedAt)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    } else if session.isLoading {
                        ProgressView("بارکردنی دۆخ…")
                            .frame(maxWidth: .infinity, minHeight: 120)
                    } else {
                        VStack(spacing: 10) {
                            Label("پوختەی داشبۆرد بەردەست نییە", systemImage: "exclamationmark.triangle")
                                .font(.headline)
                                .foregroundStyle(.secondary)
                            Text("تکایە پەیوەندی و خزمەتگوزاری بپشکنە و دووبارە هەوڵ بدە.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity, minHeight: 120)
                        .padding()
                        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
                    }

                    if let error = session.errorMessage {
                        Text(error).font(.footnote).foregroundStyle(.red)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    Button {
                        Task { await session.refresh() }
                    } label: {
                        Label("نوێکردنەوە", systemImage: "arrow.clockwise")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(session.isLoading)

                    Button(role: .destructive) {
                        Task { await session.signOut() }
                    } label: {
                        Label("چوونەدەرەوە", systemImage: "rectangle.portrait.and.arrow.right")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .disabled(session.isLoading)
                }
                .padding()
            }
            .background(Color.black)
            .navigationTitle("پوختەی بۆت")
            .toolbarColorScheme(.dark, for: .navigationBar)
        }
    }

    private var safetyBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("تەنها Paper Trading", systemImage: "lock.shield.fill")
                .font(.headline)
                .foregroundStyle(.green)
            Text("ئەم وەشانە تەنها داتای خەیاڵی دەخوێنێتەوە. هیچ کلیلی وۆڵێت، signing، transaction submission یان Mainnet control نییە.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color.green.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .combine)
    }

    private func metric(title: String, value: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline).foregroundStyle(.secondary)
            Text(value).font(.system(size: metricValueSize, weight: .bold, design: .rounded))
            Text(detail).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .combine)
    }

    private func statusCard(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(value).font(.headline)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .combine)
    }
}
