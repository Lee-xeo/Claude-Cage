import Cocoa
import UniformTypeIdentifiers

enum CageSharedClipboard {
    enum Content {
        case files([URL])
        case text(String)
        case png(Data)
        case imageTooLarge
    }

    // AppKit can stop at a broken representation even if the same item
    // contains a usable bitmap. Never inspect app-private data or take a
    // different picture from another item to replace the first one.
    private static let bitmapTypes = Set([UTType.png, .tiff, .jpeg, .gif, .bmp, .heic, .heif, .webP]
        .map { NSPasteboard.PasteboardType($0.identifier) })

    private static func bitmap(_ board: NSPasteboard, revision: Int) -> NSBitmapImageRep? {
        guard board.changeCount == revision else { return nil }
        if let image = NSImage(pasteboard: board), let tiff = image.tiffRepresentation,
           let bitmap = NSBitmapImageRep(data: tiff) { return bitmap }
        guard board.changeCount == revision, let items = board.pasteboardItems, items.count == 1 else { return nil }
        let item = items[0]
        let types = item.types.filter(bitmapTypes.contains)
        guard types.count > 1 else { return nil }
        for type in types {
            guard board.changeCount == revision else { return nil }
            if let data = item.data(forType: type), let bitmap = NSBitmapImageRep(data: data) { return bitmap }
        }
        return nil
    }

    // Lazy data providers may yield to a new copy while we read. A stale
    // snapshot must not become an empty selection or paste the newer copy.
    static func read(_ board: NSPasteboard, revision: Int) -> Content? {
        guard board.changeCount == revision else { return nil }
        let content: Content
        if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            content = .files(urls)
        } else if let text = text(board) {
            content = .text(text)
        } else if let bitmap = bitmap(board, revision: revision) {
            if bitmap.pixelsWide > 0, bitmap.pixelsHigh > 0,
               bitmap.pixelsWide <= 40_000_000 / bitmap.pixelsHigh,
               let png = bitmap.representation(using: .png, properties: [:]), png.count <= 20 * 1024 * 1024 {
                content = .png(png)
            } else { content = .imageTooLarge }
        } else {
            guard board.changeCount == revision else { return nil }
            content = .text(board.string(forType: .string) ?? "")
        }
        return board.changeCount == revision ? content : nil
    }

    // Spreadsheet and Office cell formats that publish a rendered image preview
    // (TIFF/PNG/PDF) alongside the cell text. Reading the image preview would
    // materialize lazy NSPasteboardItemDataProviders and replace the host copy
    // with a bitmap, breaking Excel's copy selection and formulas (#1566).
    private static let spreadsheetTypes: Set<String> = [
        "com.microsoft.Excel-Biff-12",
        "com.microsoft.Excel-Biff-8",
        "com.microsoft.Excel-Biff-5",
        "com.microsoft.XML-Spreadsheet",
        "Biff12",
        "Biff8",
        "Biff5",
        "XML Spreadsheet",
        "public.comma-separated-values-text",
        "org.oasis-open.opendocument.spreadsheet",
        "com.apple.iWork.TSPNativeData",
    ]

    // Office object descriptors advertised by Microsoft Office for Mac (e.g.
    // Excel 16.x cell copies without public.rtf). When paired with plain text
    // (.string), treat the pasteboard as text so lazy image previews are never
    // materialized; pure picture/shape copies without plain text remain images.
    private static let officeObjectTypes: Set<String> = [
        "com.microsoft.Object-Descriptor",
        "com.microsoft.DataObject",
        "com.microsoft.Link-Source-Descriptor",
    ]

    static func hasSpreadsheetFormat(_ types: [NSPasteboard.PasteboardType]) -> Bool {
        types.contains { type in
            spreadsheetTypes.contains(type.rawValue)
                || UTType(type.rawValue)?.conforms(to: .commaSeparatedText) == true
        }
    }

    static func hasRichOrOfficeTextFormat(_ types: [NSPasteboard.PasteboardType]) -> Bool {
        if hasSpreadsheetFormat(types) { return true }
        if types.contains(.rtf) || types.contains(.rtfd) { return true }
        if types.contains(.string) && types.contains(where: { officeObjectTypes.contains($0.rawValue) }) {
            return true
        }
        return false
    }

    // Returns text for rich-text/spreadsheet copies without touching any image
    // pasteboard type, or nil if the pasteboard is not a rich/spreadsheet copy.
    static func richText(_ board: NSPasteboard) -> String? {
        guard let types = board.types, !types.isEmpty else { return nil }
        let cells = hasSpreadsheetFormat(types)
        if !cells && !hasRichOrOfficeTextFormat(types) { return nil }
        if let text = board.string(forType: .string), !text.isEmpty { return text }
        return cells ? "" : nil
    }

    // Word processors and spreadsheets publish a rendered preview (PDF or a
    // bitmap) next to the text they copied. Such a copy is text: sharing the
    // preview would replace the text with a picture on both sides.
    static func text(_ board: NSPasteboard) -> String? {
        if let rich = richText(board) { return rich }
        guard let types = board.types, !types.isEmpty else { return nil }
        if types.contains(where: { UTType($0.rawValue)?.conforms(to: .image) == true }) {
            return nil
        }
        guard let text = board.string(forType: .string), !text.isEmpty else { return nil }
        return text
    }

    static func normalizeLineEndings(_ value: String) -> String {
        value.replacingOccurrences(of: "\r\n", with: "\n")
             .replacingOccurrences(of: "\r", with: "\n")
    }

    // A guest may echo the cell or rich text back with normalized Unix line
    // endings. Keep the original clipboard owner, formulas, and formatting.
    static func shouldPreserveHostRichText(_ board: NSPasteboard, incomingText: String) -> Bool {
        guard let existing = richText(board) else { return false }
        return normalizeLineEndings(existing) == normalizeLineEndings(incomingText)
    }
}
