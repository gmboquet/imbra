import Foundation
import XCTest
@testable import ImbraClientContracts

final class ChatTests: XCTestCase {
    func testPreparedLibrarySourcesRetainProvenanceAndRequireMatchingVersions() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let values = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf:
            root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/workspace/chat-sources.valid.json"))) as? [String: Any])
        func decode<T: WorkspaceValue>(_ type: T.Type) throws -> T {
            try WorkspaceContracts.decode(type, from: JSONSerialization.data(withJSONObject: XCTUnwrap(values[T.schemaDefinition])))
        }
        let prepared = try decode(ChatSourceDetail.self)
        let question = try decode(ChatHumanStatement.self)
        let send = try decode(ChatSend.self)
        XCTAssertEqual(question.source?.id, prepared.id)
        XCTAssertEqual(send.source, prepared.id)
        XCTAssertTrue(prepared.files[0].parts.contains { $0.kind == "image" })
        var invalid = try XCTUnwrap(values["chat_human_statement"] as? [String: Any])
        invalid["schema_version"] = "1.0.0"
        XCTAssertThrowsError(try WorkspaceContracts.decode(ChatHumanStatement.self, from: JSONSerialization.data(withJSONObject: invalid)))
        invalid = try XCTUnwrap(values["chat_human_statement"] as? [String: Any])
        invalid.removeValue(forKey: "source")
        XCTAssertThrowsError(try WorkspaceContracts.decode(ChatHumanStatement.self, from: JSONSerialization.data(withJSONObject: invalid)))
    }

    func testDurableSubmissionAndReplyStatusRejectInconsistentCompletion() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let values = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf:
            root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/workspace/chat-execution.json"))) as? [String: Any])
        func decode<T: WorkspaceValue>(_ type: T.Type) throws -> T {
            try WorkspaceContracts.decode(type, from: JSONSerialization.data(withJSONObject: XCTUnwrap(values[T.schemaDefinition])))
        }
        let submission = try decode(ChatSubmissionResult.self)
        let selector = try decode(ChatExecutionRequest.self)
        let finished = try decode(ChatExecution.self)
        XCTAssertEqual(submission.message.id, submission.execution.message)
        XCTAssertEqual(submission.execution.state, "queued")
        XCTAssertEqual(selector.message, finished.message)
        XCTAssertEqual(finished.state, "published")
        XCTAssertNotNil(finished.reply)
        var invalid = try XCTUnwrap(values["chat_execution"] as? [String: Any])
        invalid["reply"] = NSNull()
        XCTAssertThrowsError(try WorkspaceContracts.decode(ChatExecution.self, from: JSONSerialization.data(withJSONObject: invalid)))
        invalid = try XCTUnwrap(values["chat_execution"] as? [String: Any])
        invalid["state"] = "active"
        XCTAssertThrowsError(try WorkspaceContracts.decode(ChatExecution.self, from: JSONSerialization.data(withJSONObject: invalid)))
    }

    func testStoredGroupMembershipAndHumanStatementsDecode() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let values = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf:
            root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/workspace/chat.json"))) as? [String: Any])
        func decode<T: WorkspaceValue>(_ type: T.Type) throws -> T {
            try WorkspaceContracts.decode(type, from: JSONSerialization.data(withJSONObject: XCTUnwrap(values[T.schemaDefinition])))
        }
        _ = try decode(ChatIdentityPage.self)
        _ = try decode(ChatCreate.self)
        _ = try decode(ChatDetail.self)
        _ = try decode(ChatRequest.self)
        _ = try decode(ChatUpdate.self)
        _ = try decode(ChatChanged.self)
        _ = try decode(ChatPage.self)
        _ = try decode(ChatMessagesRequest.self)
        _ = try decode(ChatSend.self)
        let result = try decode(ChatMessageResult.self)
        let page = try decode(ChatMessagePage.self)
        guard case let .statement(statement) = result.message,
              case let .statement(first) = page.items[0] else { return XCTFail("Expected human statements") }
        XCTAssertEqual(statement.authorKind, "human")
        XCTAssertEqual(first.participants.count, 2)
        var send = try XCTUnwrap(values["chat_send"] as? [String: Any])
        send["author"] = "model"
        XCTAssertThrowsError(try WorkspaceContracts.decode(ChatSend.self, from: JSONSerialization.data(withJSONObject: send)))
    }

    func testPublishedModelReplyRetainsTypedProvenanceAndRejectsForgedMessages() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let values = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf:
            root.appendingPathComponent("contracts/upstream/imbra/v1/fixtures/workspace/chat-replies.json"))) as? [String: Any])
        let raw = try JSONSerialization.data(withJSONObject: XCTUnwrap(values["chat_message_page"]))
        let page = try WorkspaceContracts.decode(ChatMessagePage.self, from: raw)
        guard case let .statement(question) = page.items[0],
              case let .reply(reply) = page.items[1] else { return XCTFail("Expected a question and reply") }
        XCTAssertEqual(reply.replyTo, question.id)
        XCTAssertEqual(reply.provenance.identity.name, "Research")
        XCTAssertEqual(reply.provenance.qualityStatus, "not_evaluated")
        XCTAssertTrue(reply.provenance.textComplete)
        let original = try XCTUnwrap(values["chat_statement"] as? [String: Any])
        for (key, replacement) in [("schema_version", "2.0.0"), ("author_kind", "human"), ("kind", "statement")] {
            var forged = original; forged[key] = replacement
            XCTAssertThrowsError(try WorkspaceContracts.decode(ChatStatement.self, from: JSONSerialization.data(withJSONObject: forged)))
        }
        var missing = original; missing.removeValue(forKey: "provenance")
        XCTAssertThrowsError(try WorkspaceContracts.decode(ChatStatement.self, from: JSONSerialization.data(withJSONObject: missing)))
    }
}
