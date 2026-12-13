import OpenClawKit
import Testing
@testable import OpenClawChatUI

struct ChatActivityRefreshTests {
    @MainActor @Test func `refresh keeps the current child run`() async {
        let parent = "agent:main:main"
        let key = "agent:main:dashboard:third"
        let active = OpenClawChatSessionEntry(
            key: key,
            kind: "direct",
            classification: "dashboard",
            updatedAt: 100,
            sessionId: "same",
            parentSessionKey: parent,
            status: "running",
            hasActiveRun: true,
            subagentRunState: "historical",
            startedAt: 200)
        let children = [
            OpenClawChatSessionEntry(key: "subagent:a", status: "running", startedAt: 10),
            OpenClawChatSessionEntry(key: "subagent:b", status: "queued", startedAt: 20),
            active,
            OpenClawChatSessionEntry(key: "subagent:d", status: "done", subagentRunState: "paused", startedAt: 300),
        ]
        var partial = active
        partial.subagentRunState = nil
        let page = [partial]
        let model = OpenClawChatViewModel(sessionKey: parent, transport: TestChatTransport(
            historyResponses: [],
            listSessionsHook: { _ in
                .init(ts: 210, path: nil, count: 1, totalCount: 100, hasMore: true, defaults: nil, sessions: page)
            }, listChildSessionsHook: { _ in .init(rows: children, isComplete: true) }))
        func checkRoster() {
            let input = model.activityInput(approvalPending: false, showsProgress: false)
            let pill = ChatActivityRules.pills(input).first
            #expect(pill?.label == "4 working")
            #expect(pill?.avatarKeys == children.prefix(3).map(\.key))
            #expect(input.children.map(\.state) == [.working, .queued, .working, .waiting])
        }
        await model.loadActivityChildren(model.activityChildrenRequest)
        checkRoster()
        await model.fetchSessions(limit: 50)
        checkRoster()
        await model.loadActivityChildren(model.activityChildrenRequest)
        let stale = OpenClawChatSessionsChangedEvent(
            sessionKey: key,
            reason: "",
            phase: "message",
            updatedAt: 100,
            status: "done",
            hasActiveRun: false,
            startedAt: 50,
            endedAt: 90)
        _ = model.handleTransportEvent(.sessionsChanged(stale))
        checkRoster()
        _ = model.handleTransportEvent(.sessionsChanged(.init(
            sessionKey: key,
            reason: "",
            phase: "end",
            updatedAt: 100,
            status: "done",
            hasActiveRun: false,
            startedAt: 200,
            endedAt: 250)))
        #expect(model.activityChildren.roster.map(\.state) == [.working, .queued, .done, .waiting])
        _ = model.handleTransportEvent(.sessionsChanged(.init(
            sessionKey: key,
            reason: "",
            phase: "start",
            updatedAt: 100,
            status: "running",
            hasActiveRun: true,
            startedAt: 260)))
        checkRoster()
    }
}
