import Foundation

/// Serializes saves and backup rotation even when a new page is loading.
actor PlanStore {
    private let directory: URL
    private let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    private let byteLimit = 20 * 1024 * 1024

    init(directory: URL = URL.applicationSupportDirectory.appendingPathComponent("Zhaomu", isDirectory: true)) {
        self.directory = directory
    }

    private var current: URL { directory.appendingPathComponent("plan.json") }
    private var previous: URL { directory.appendingPathComponent("plan.previous.json") }

    func read(previous usePrevious: Bool = false) throws -> String {
        do {
            return try readText(at: usePrevious ? previous : current)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return ""
        }
    }

    func write(_ value: String) throws {
        let bytes = try checkedPlan(value)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // Either write may fail. In both cases the old current file remains intact.
        let existing: Data?
        do {
            existing = try Data(contentsOf: current, options: .mappedIfSafe)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            existing = nil
        }
        if let old = existing {
            if old == bytes { return }
            try old.write(to: previous, options: options)
        }
        try bytes.write(to: current, options: options)
    }

    func exportFile(_ value: String) throws -> URL {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        let name = "Meridian备份-\(formatter.string(from: Date()))-\(UUID().uuidString.prefix(6)).json"
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        try checkedPlan(value).write(to: file, options: options)
        return file
    }

    // The JS model is responsible for validating the full plan and all task references.
    private func checkedPlan(_ value: String) throws -> Data {
        guard value.utf8.count <= byteLimit else { throw StorageError.tooLarge }
        let bytes = Data(value.utf8)
        guard let plan = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              plan["version"] as? Int == 1, plan["tasks"] is [Any] else {
            throw StorageError.invalid
        }
        return bytes
    }

    func readText(at url: URL) throws -> String {
        let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
        guard bytes.count <= byteLimit else { throw StorageError.tooLarge }
        guard var text = String(data: bytes, encoding: .utf8) else { throw StorageError.invalid }
        if text.first == "\u{FEFF}" { text.removeFirst() }
        guard !text.isEmpty else { throw StorageError.invalid }
        return text
    }

    private enum StorageError: LocalizedError {
        case invalid, tooLarge
        var errorDescription: String? {
            switch self {
            case .invalid: return "无法读取文件，请选择 Meridian 导出的 JSON 备份。"
            case .tooLarge: return "备份大小不能超过 20 MB。"
            }
        }
    }
}
