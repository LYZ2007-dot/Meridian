import XCTest
import WebKit
@testable import Zhaomu

final class PlannerTests: XCTestCase {
    private func temporaryStore() -> PlanStore {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return PlanStore(directory: folder)
    }

    func testPersistenceAndBackupRotation() async throws {
        let store = temporaryStore()
        let first = #"{"version":1,"tasks":[],"theme":"paper"}"#
        let second = #"{"version":1,"tasks":[],"theme":"clear"}"#
        let initial = try await store.read()
        XCTAssertEqual(initial, "")
        try await store.write(first)
        try await store.write(second)
        try await store.write(second)
        do {
            try await store.write("{}")
            XCTFail("Invalid input should not replace the plan")
        } catch {}
        let current = try await store.read()
        let previous = try await store.read(previous: true)
        XCTAssertEqual(current, second)
        XCTAssertEqual(previous, first)
    }

    func testJSONExportRoundTrip() async throws {
        let store = temporaryStore()
        let plan = #"{"version":1,"tasks":[],"groups":[{"id":0,"name":"课业任务","icon":"BookOpen","tone":0}]}"#
        let file = try await store.exportFile(plan)
        defer { try? FileManager.default.removeItem(at: file) }
        XCTAssertEqual(file.pathExtension, "json")
        let copy = try await store.readText(at: file)
        XCTAssertEqual(copy, plan)
        let original = try await store.read()
        XCTAssertTrue(original.isEmpty)
    }

    @MainActor
    func testImportCopyRemovedAfterReadAndOnFailure() async throws {
        let store = temporaryStore()
        let bridge = PlannerBridge(host: PlannerController(), store: store)
        let plan = #"{"version":1,"tasks":[]}"#
        let source = try await store.exportFile(plan)
        defer { try? FileManager.default.removeItem(at: source) }
        let copy = source.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: copy) }
        try FileManager.default.copyItem(at: source, to: copy)
        let text = try await bridge.readImportCopy(at: copy)
        XCTAssertEqual(text, plan)
        XCTAssertFalse(FileManager.default.fileExists(atPath: copy.path))
        try Data([0xff]).write(to: copy)
        do {
            _ = try await bridge.readImportCopy(at: copy)
            XCTFail("Invalid UTF-8 should fail")
        } catch {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: copy.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: source.path))
    }

    @MainActor
    func testBundledPageCanSaveInWebKit() async throws {
        let controller = PlannerController()
        controller.store = temporaryStore()
        controller.loadViewIfNeeded()
        let webView = try XCTUnwrap(controller.browser)
        for _ in 0..<200 {
            if webView.url != nil && !webView.isLoading { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertEqual(webView.url?.lastPathComponent, "index.html")
        let result = try await webView.callAsyncJavaScript("""
            if (!window.__ZHAOMU_IOS__ || !window.Mobile?.native) throw new Error('Missing native bridge');
            const bridge = window.Mobile.native;
            const value = JSON.stringify({version: 1, tasks: []});
            await bridge.postMessage({action: 'write', value});
            return await bridge.postMessage({action: 'read'});
            """, contentWorld: .page)
        let expected = #"{"version":1,"tasks":[]}"#
        XCTAssertEqual(result as? String, expected)
        let onDisk = try await controller.store.read()
        XCTAssertEqual(onDisk, expected)
    }
}
