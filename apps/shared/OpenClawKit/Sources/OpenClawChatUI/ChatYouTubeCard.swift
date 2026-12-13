#if os(iOS)
import SwiftUI
import WebKit

struct ChatYouTubeCard: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.openClawChatGateway) private var gateway
    @Environment(\.openClawEmbeddedBrowserUnavailableReason) private var browserUnavailableReason
    let video: ChatYouTubeVideo
    let title: String?
    let sandbox: String?
    @State private var cover: UIImage?
    @State private var playing = false

    private var name: String {
        let trimmed = self.title?.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "YouTube video")
    }

    private var canPlay: Bool {
        self.browserUnavailableReason == nil && (self.sandbox == nil || self.sandbox == "scripts") &&
            self.gateway?.allowsYouTubePlayback() == true
    }

    @ViewBuilder private var playGlyph: some View {
        let glyph = Image(systemName: self.canPlay ? "play.fill" : "arrow.up.right").frame(width: 44, height: 44)
        if #available(iOS 26, *) {
            glyph.glassEffect(.regular.interactive(), in: .circle)
        } else {
            glyph.background(.regularMaterial, in: Circle())
        }
    }

    var body: some View {
        Group {
            if let cover {
                VStack(spacing: 0) {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(self.name)
                            .font(OpenClawChatTypography.footnoteSemiBold)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Link(destination: self.video.watch) {
                            HStack(spacing: 3) {
                                Text(verbatim: "YouTube")
                                Image(systemName: "arrow.up.right").accessibilityHidden(true)
                            }
                            .font(OpenClawChatTypography.footnote)
                            .frame(minHeight: 44)
                        }
                    }
                    .padding(.horizontal, 12)
                    Color.clear.aspectRatio(16 / 9, contentMode: .fit)
                        .overlay {
                            if self.playing, self.canPlay {
                                YouTubePlayer(video: self.video)
                            } else {
                                Button {
                                    if self.canPlay { self.playing = true } else { self.openURL(self.video.watch) }
                                } label: {
                                    ZStack {
                                        GeometryReader { proxy in
                                            Image(uiImage: cover).resizable().scaledToFill()
                                                .frame(width: proxy.size.width, height: proxy.size.height)
                                                .clipped()
                                        }
                                        self.playGlyph
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(self
                                    .canPlay ? String(localized: "Play video") : String(localized: "Open on YouTube"))
                            }
                        }
                }
                .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 12))
                .clipShape(.rect(cornerRadius: 12))
            } else {
                Link(destination: self.video.watch) {
                    HStack(spacing: 8) {
                        Image(systemName: "play.rectangle").accessibilityHidden(true)
                        Text(self.name).font(OpenClawChatTypography.callout)
                        Image(systemName: "arrow.up.right").accessibilityHidden(true)
                    }
                    .frame(minHeight: 44)
                }
            }
        }
        .task(id: self.video.cover) {
            guard let (data, response) = try? await YouTubeCoverLoader.session.data(from: self.video.cover),
                  (response as? HTTPURLResponse)?.statusCode == 200, response.url == self.video.cover,
                  response.mimeType == "image/jpeg", !Task.isCancelled else { return }
            self.cover = UIImage(data: data)
        }
        .onChange(of: self.canPlay) { _, allowed in if !allowed { self.playing = false } }
        .onDisappear { self.playing = false }
    }
}

private final class YouTubeCoverLoader: NSObject, URLSessionTaskDelegate {
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration: config, delegate: YouTubeCoverLoader(), delegateQueue: nil)
    }()

    func urlSession(
        _: URLSession,
        task _: URLSessionTask,
        willPerformHTTPRedirection _: HTTPURLResponse,
        newRequest _: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void)
    {
        completionHandler(nil)
    }
}

private struct YouTubePlayer: UIViewRepresentable {
    let video: ChatYouTubeVideo

    func makeCoordinator() -> Coordinator {
        Coordinator(playerURL: self.video.player)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        var request = URLRequest(url: self.video.player)
        if let id = Bundle.main.bundleIdentifier {
            request.setValue("https://\(id.lowercased())/", forHTTPHeaderField: "Referer")
        }
        web.load(request)
        return web
    }

    func updateUIView(_: WKWebView, context _: Context) {}

    static func dismantleUIView(_ webView: WKWebView, coordinator _: Coordinator) {
        webView.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        let playerURL: URL
        init(playerURL: URL) {
            self.playerURL = playerURL
        }

        func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard action.targetFrame != nil, let url = action.request.url else { return .cancel }
            if action.targetFrame?.isMainFrame == true { return url == self.playerURL ? .allow : .cancel }
            return url.scheme == "https" && url.host == self.playerURL.host ? .allow : .cancel
        }
    }
}
#endif
