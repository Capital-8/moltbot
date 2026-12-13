import Foundation
import Markdown

struct ChatYouTubeVideo: Hashable {
    let watch: URL
    let player: URL
    let cover: URL

    init?(_ raw: String?) {
        guard let raw, let url = URLComponents(string: raw), url.scheme?.lowercased() == "https",
              url.user == nil, url.password == nil, url.port == nil || url.port == 443,
              let host = url.host?.lowercased() else { return nil }
        let query = url.queryItems ?? []
        var fragment = URLComponents()
        fragment.percentEncodedQuery = url.percentEncodedFragment
        let times = fragment.queryItems?.filter { $0.name == "t" } ?? []
        guard times.count <= 1, ["v", "t", "start"].allSatisfy({ key in query.count { $0.name == key } <= 1 })
        else { return nil }
        let page = ["youtube.com", "www.youtube.com", "m.youtube.com"].contains(host)
        let path = url.percentEncodedPath
        let id: String
        if page, path == "/watch", let value = query.first(where: { $0.name == "v" })?.value {
            id = value
        } else {
            guard !query.contains(where: { $0.name == "v" }) else { return nil }
            var parts = path.split(separator: "/", omittingEmptySubsequences: false)
            guard parts.first?.isEmpty == true else { return nil }
            parts.removeFirst()
            if parts.last?.isEmpty == true { parts.removeLast() }
            switch (host, parts.count, parts.first) {
            case ("youtu.be", 1, _): break
            case (_, 2, "embed")
                where page || ["youtube-nocookie.com", "www.youtube-nocookie.com"].contains(host): break
            case (_, 2, "shorts"), (_, 2, "live"): guard page else { return nil }
            default: return nil
            }
            guard let last = parts.last else { return nil }
            id = String(last)
        }
        guard id.wholeMatch(of: /[A-Za-z0-9_-]{11}/) != nil else { return nil }
        let start = query.first { $0.name == "start" } ?? query.first { $0.name == "t" } ?? times.first
        guard let seconds = Self.startSeconds(start) else { return nil }
        guard var watch = URL(string: "https://www.youtube.com/watch?v=\(id)"),
              let cover = URL(string: "https://i.ytimg.com/vi/\(id)/hqdefault.jpg"),
              var player = URL(string: "https://www.youtube-nocookie.com/embed/\(id)?playsinline=1&autoplay=1")
        else { return nil }
        if seconds > 0 {
            watch.append(queryItems: [URLQueryItem(name: "t", value: String(seconds))])
            player.append(queryItems: [URLQueryItem(name: "start", value: String(seconds))])
        }
        self.watch = watch
        self.cover = cover
        self.player = player
    }

    private static func startSeconds(_ start: URLQueryItem?) -> Int? {
        var seconds = 0
        if let start {
            guard let value = start.value, !value.isEmpty else { return nil }
            if value.wholeMatch(of: /[0-9]+/) != nil, let number = Int(value) {
                seconds = number
            } else {
                guard let match = value.lowercased().wholeMatch(of: /(?:([0-9]+)h)?(?:([0-9]+)m)?(?:([0-9]+)s)?/)
                else { return nil }
                for (unit, multiplier) in [(match.1, 3600), (match.2, 60), (match.3, 1)] {
                    guard let unit else { continue }
                    guard let number = Int(unit), number <= (9_007_199_254_740_991 - seconds) / multiplier
                    else { return nil }
                    seconds += number * multiplier
                }
            }
            guard seconds <= 9_007_199_254_740_991 else { return nil }
        }
        return seconds
    }
}

extension OpenClawChatCanvasPreview {
    var youTubeVideo: ChatYouTubeVideo? {
        guard self.kind == "canvas", self.surface == "assistant_message", self.render == "url", self.mcpApp == nil
        else { return nil }
        return ChatYouTubeVideo(self.url)
    }

    var isInlinePreview: Bool {
        #if os(iOS)
        self.inlineWidgetPath != nil || self.youTubeVideo != nil
        #else
        self.inlineWidgetPath != nil
        #endif
    }
}

extension ChatMarkdownPreprocessor {
    static func projectYouTubeEmbeds(_ content: [OpenClawChatMessageContent]) -> [OpenClawChatMessageContent] {
        guard content.contains(where: { $0.text?.localizedCaseInsensitiveContains("[embed") == true })
        else { return content }
        let projected = content.filter { $0.type == "canvas" && $0.preview?.youTubeVideo != nil }
        var consumed = Set<ChatYouTubeVideo>()
        let parts = content.map { item -> [OpenClawChatMessageContent] in
            guard item.type == "text", let text = item.text,
                  text.localizedCaseInsensitiveContains("[embed") else { return [item] }
            let map = MarkdownSourceMap(text)
            var protected: [Range<String.Index>] = []
            func collect(_ node: any Markup) {
                if node is Markdown.CodeBlock || node is Markdown.InlineCode || node is Markdown
                    .Link || node is Markdown.InlineHTML || node is Markdown.HTMLBlock
                {
                    if let source = node.range, let range = map.range(for: source) { protected.append(range) }
                } else {
                    for child in node.children {
                        collect(child)
                    }
                }
            }
            collect(Document(parsing: text))
            var remaining = text[...]
            var stripped = ""
            var previews: [OpenClawChatMessageContent] = []
            for match in text.matches(of: /(?i)\[embed\s+([^\]]*?)(?:\/\]|\][\s\S]*?\[\/embed\])/) {
                guard !protected.contains(where: { $0.overlaps(match.range) }), !ChatMarkdownBlockSyntax.isEscaped(
                    at: match.range.lowerBound,
                    in: text) else { continue }
                var attributes: [String: String] = [:]
                for attr in match.1.matches(of: /(?:^|\s+)([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/) {
                    attributes[attr.1.lowercased()] = (attr.2 ?? attr.3)
                        .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
                }
                guard attributes["target"] == nil || attributes["target"] == "assistant_message",
                      let video = ChatYouTubeVideo(attributes["url"]) else { continue }
                stripped += remaining[..<match.range.lowerBound]
                remaining = text[match.range.upperBound...]
                if consumed.insert(video).inserted {
                    if let existing = projected.first(where: { $0.preview?.youTubeVideo == video }) {
                        previews.append(existing)
                        continue
                    }
                    previews.append(OpenClawChatMessageContent(
                        type: "canvas",
                        preview: OpenClawChatCanvasPreview(
                            kind: "canvas",
                            surface: "assistant_message",
                            render: "url",
                            title: attributes["title"],
                            preferredHeight: nil,
                            url: video.watch.absoluteString,
                            viewId: nil,
                            sandbox: nil)))
                }
            }
            guard remaining.startIndex != text.startIndex else { return [item] }
            var prose = item
            prose.text = stripped + remaining
            return (prose.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? [prose] : []) +
                previews
        }
        return zip(content, parts).flatMap { item, replacement -> [OpenClawChatMessageContent] in
            if item.type == "canvas", let video = item.preview?.youTubeVideo, consumed.contains(video) { return [] }
            return replacement
        }
    }
}
