import Foundation
import XCTest
@testable import OpenClawChatUI

final class ChatYouTubeVideoTests: XCTestCase {
    func testAssistantEmbedPreservesCodeAndUsesProjectedPolicyOnce() throws {
        let text = #"""
        Code: `[embed url="https://youtu.be/JkLmNoPqR_2" /]`

        [embed url="https://youtu.be/AbCdEfGhI_1?t=1m30s&si=ignored" title="Video" /]
        """#
        let preview = OpenClawChatCanvasPreview(
            kind: "canvas",
            surface: "assistant_message",
            render: "url",
            title: "Video",
            preferredHeight: nil,
            url: "https://www.youtube.com/watch?v=AbCdEfGhI_1&t=90",
            viewId: nil,
            sandbox: "strict")
        let content = [OpenClawChatMessageContent(type: "text", text: text), .init(type: "canvas", preview: preview)]
        let answer = OpenClawChatMessage(role: "assistant", content: content, timestamp: nil)
        XCTAssertEqual(answer.content.compactMap(\.preview), [preview])
        XCTAssertEqual(
            answer.content.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines),
            #"Code: `[embed url="https://youtu.be/JkLmNoPqR_2" /]`"#)
        let shortcodeOnly = OpenClawChatMessage(role: "assistant", content: [content[0]], timestamp: nil)
        XCTAssertEqual(
            shortcodeOnly.content.compactMap { $0.preview?.youTubeVideo?.watch },
            try [XCTUnwrap(preview.youTubeVideo).watch])
        XCTAssertEqual(
            OpenClawChatMessage(role: "user", content: [content[0]], timestamp: nil).content.first?.text,
            text)
    }

    func testOnlyCanonicalYouTubeDestinationsSurvive() throws {
        let video = try XCTUnwrap(ChatYouTubeVideo("https://m.youtube.com/shorts/AbCdEfGhI_1?t=3s&token=discard"))
        XCTAssertEqual(video.watch.absoluteString, "https://www.youtube.com/watch?v=AbCdEfGhI_1&t=3")
        XCTAssertEqual(video.cover.absoluteString, "https://i.ytimg.com/vi/AbCdEfGhI_1/hqdefault.jpg")
        XCTAssertEqual(
            video.player.absoluteString,
            "https://www.youtube-nocookie.com/embed/AbCdEfGhI_1?playsinline=1&autoplay=1&start=3")
        for url in [
            "http://youtu.be/AbCdEfGhI_1",
            "https://name@youtu.be/AbCdEfGhI_1",
            "https://youtu.be.evil.example/AbCdEfGhI_1",
            "https://youtu.be:444/AbCdEfGhI_1",
            "https://youtu.be/bad-id",
            "https://youtu.be/AbCdEfGhI_1?t=1&t=2",
        ] {
            XCTAssertNil(ChatYouTubeVideo(url), url)
        }
    }
}
