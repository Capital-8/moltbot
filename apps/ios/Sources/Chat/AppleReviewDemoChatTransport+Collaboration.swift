import Foundation
import OpenClawChatUI

/// Answers for the shared chat fixture's multiplayer requests. Screenshots and UI tests only.
extension LocalFixtureChatStore {
    static var collaborationMethods: Set<String> {
        Set(self.collaborationAnswers.keys)
    }

    /// One entry per Gateway method the fixture answers.
    private static var collaborationAnswers: [String: @Sendable (OpenClawChatGatewayRequest) throws -> Data] {
        [
            "system-presence": { _ in Data(Self.sharedChatRoster.utf8) },
            "sessions.viewers.set": { _ in Data(#"{"sessionKeys":["agent:main:main"]}"#.utf8) },
            "users.mentionable": Self.mentionable,
        ]
    }

    /// `--openclaw-shared-chat-single-user`: the same chat on a Gateway only one person signs in to.
    static var sharedChatSingleUser: Bool {
        ProcessInfo.processInfo.arguments.contains("--openclaw-shared-chat-single-user")
    }

    /// You, obviyus, josh and Mariana have the chat open.
    private static var sharedChatRoster: String {
        let people = [
            ("fixture-conn", "fixture-you", "Victor"),
            ("fixture-obviyus", "mock-user-obviyus", "obviyus"),
            ("fixture-josh", "mock-user-josh", "josh"),
            ("fixture-mariana", "mock-user-mariana", "Mariana Albuquerque Fontes"),
        ]
        let rows = people.map { connection, profile, name in
            #"{"ts":1,"connectionId":"\#(connection)","watchedSessions":["agent:main:main"],"user":"#
                + #"{"id":"\#(profile)","identity":{"type":"profile","id":"\#(profile)"},"name":"\#(name)"}}"#
        }
        return "[" + rows.joined(separator: ",") + "]"
    }

    /// josh, obviyus and Mariana, filtered by the typed name.
    private static func mentionable(_ request: OpenClawChatGatewayRequest) throws -> Data {
        let query = (request.params["query"]?.value as? String ?? "").lowercased()
        let people = [
            ("mock-user-josh", "josh"),
            ("mock-user-obviyus", "obviyus"),
            ("mock-user-mariana", "Mariana Albuquerque Fontes"),
        ]
        let users = people.filter { query.isEmpty || $0.1.lowercased().hasPrefix(query) }.map {
            #"{"profileId":"\#($0.0)","displayName":"\#($0.1)","online":true}"#
        }
        return Data(#"{"users":[\#(users.joined(separator: ","))],"truncated":false}"#.utf8)
    }

    func collaborationResponse(_ request: OpenClawChatGatewayRequest) throws -> Data {
        guard let answer = Self.collaborationAnswers[request.method] else { throw URLError(.unsupportedURL) }
        return try answer(request)
    }
}
