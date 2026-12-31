import Cocoa

private final class LazyProbeProvider: NSObject, NSPasteboardItemDataProvider {
    let values: [NSPasteboard.PasteboardType: Data]
    var requested: [NSPasteboard.PasteboardType] = []
    var onRead: ((NSPasteboard.PasteboardType) -> Void)?

    init(_ values: [NSPasteboard.PasteboardType: Data]) {
        self.values = values
    }

    func pasteboard(_ pasteboard: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType) {
        requested.append(type)
        if let data = values[type] {
            item.setData(data, forType: type)
        }
        onRead?(type)
    }
}

private struct SharedClipboardTestFailure: Error, CustomStringConvertible {
    let description: String
}

@main
enum SharedClipboardTests {
    static func check(_ condition: Bool, _ message: String, line: UInt = #line) throws {
        if !condition { throw SharedClipboardTestFailure(description: "SharedClipboardTests failed at line \(line): \(message)") }
    }

    static func makeBoard() -> NSPasteboard {
        let board = NSPasteboard.withUniqueName()
        board.clearContents()
        return board
    }

    static func checkImageFormats() throws {
        // #2154: AppKit can stop at the first advertised image even when a
        // second representation of that same picture is intact.
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 3, pixelsHigh: 2,
                                     bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false,
                                     isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        image.bitmapData!.initialize(repeating: 127, count: image.bytesPerRow * image.pixelsHigh)
        let jpeg = NSPasteboard.PasteboardType("public.jpeg")
        let custom = NSPasteboard.PasteboardType("org.example.private")
        for (bad, good, format) in [(NSPasteboard.PasteboardType.tiff, .png, NSBitmapImageRep.FileType.png),
                                    (.png, .tiff, .tiff), (.tiff, jpeg, .jpeg)] {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            let item = NSPasteboardItem()
            let provider = LazyProbeProvider([bad: Data([1, 2, 3]), good: image.representation(using: format, properties: [:])!])
            item.setDataProvider(provider, forTypes: [bad, custom, good])
            try check(board.writeObjects([item]), "write mixed image formats")
            guard case .png(let data) = CageSharedClipboard.read(board, revision: board.changeCount),
                  let pasted = NSBitmapImageRep(data: data) else {
                throw SharedClipboardTestFailure(description: "No image from \(good.rawValue) after invalid \(bad.rawValue)")
            }
            try check(pasted.pixelsWide == 3 && pasted.pixelsHigh == 2, "wrong image dimensions")
            try check(!provider.requested.contains(custom), "private data requested during image recovery")
        }

        let png = image.representation(using: .png, properties: [:])!
        do {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            let item = NSPasteboardItem()
            let provider = LazyProbeProvider([.tiff: Data(), .png: png])
            item.setDataProvider(provider, forTypes: [.tiff, .png])
            item.setString("file:///synthetic.png", forType: .fileURL)
            try check(board.writeObjects([item]), "write a file with image previews")
            guard case .files = CageSharedClipboard.read(board, revision: board.changeCount) else {
                throw SharedClipboardTestFailure(description: "file selection lost to image preview")
            }
            try check(provider.requested.isEmpty, "file preview should not be read")
        }
        do {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            let item = NSPasteboardItem()
            let provider = LazyProbeProvider([.tiff: Data(), .png: png])
            provider.onRead = { type in
                if type == .png {
                    board.clearContents()
                    board.setString("new copy", forType: .string)
                }
            }
            item.setDataProvider(provider, forTypes: [.tiff, .png])
            try check(board.writeObjects([item]), "write a changing pasteboard")
            let snapshot = CageSharedClipboard.read(board, revision: board.changeCount)
            try check(snapshot == nil && board.string(forType: .string) == "new copy", "a new copy must invalidate the pending paste")
        }
    }

    static func main() throws {
        try checkImageFormats()
        let pngHeader = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        let tiffHeader = Data([0x49, 0x49, 0x2A, 0x00])
        let objDesc = NSPasteboard.PasteboardType("com.microsoft.Object-Descriptor")
        let biff12 = NSPasteboard.PasteboardType("com.microsoft.Excel-Biff-12")

        // 1. Excel-like cell copy WITHOUT public.rtf (exact #1566 scenario):
        // must return text and NEVER materialize lazy TIFF/PNG previews.
        do {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            let provider = LazyProbeProvider([
                .string: Data("A\tB\r\n1\t2".utf8),
                .html: Data("<table><tr><td>A</td><td>B</td></tr></table>".utf8),
                .tiff: tiffHeader,
                .png: pngHeader,
                objDesc: Data([1, 2, 3]),
            ])
            let item = NSPasteboardItem()
            item.setDataProvider(provider, forTypes: [.string, .html, .tiff, .png, objDesc])
            try check(board.writeObjects([item]), "write Excel-like lazy item")

            guard case .text("A\tB\r\n1\t2") = CageSharedClipboard.read(board, revision: board.changeCount) else {
                throw SharedClipboardTestFailure(description: "Excel cells without RTF must read as text")
            }
            try check(!provider.requested.contains(.tiff), "Excel cells must not read lazy public.tiff")
            try check(!provider.requested.contains(.png), "Excel cells must not read lazy public.png")

            // Echoing the same text with Unix or classic Mac newlines must preserve host ownership.
            try check(CageSharedClipboard.shouldPreserveHostRichText(board, incomingText: "A\tB\n1\t2"), "preserve host Excel clipboard on LF echo")
            try check(CageSharedClipboard.shouldPreserveHostRichText(board, incomingText: "A\tB\r1\t2"), "preserve host Excel clipboard on CR echo")
            try check(!CageSharedClipboard.shouldPreserveHostRichText(board, incomingText: "different guest text"), "allow overwrite for different guest text")
        }

        // 2. Empty formatted Excel cell with Biff12 + TIFF preview must stay text ("") and never read TIFF.
        do {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            let provider = LazyProbeProvider([
                .string: Data(),
                .tiff: tiffHeader,
                biff12: Data([0x01]),
            ])
            let item = NSPasteboardItem()
            item.setDataProvider(provider, forTypes: [.string, .tiff, biff12])
            try check(board.writeObjects([item]), "write empty formatted Excel cell")

            try check(CageSharedClipboard.text(board) == "", "empty formatted cell must not fall back to image")
            try check(!provider.requested.contains(.tiff), "empty formatted cell must not materialize TIFF preview")
            try check(CageSharedClipboard.shouldPreserveHostRichText(board, incomingText: ""), "preserve empty formatted cell on empty echo")
        }

        // 3. Browser "Copy Image" (PNG + HTML + plain-text URL) must remain an image (text == nil).
        do {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            let item = NSPasteboardItem()
            item.setString("https://example.com/photo.png", forType: .string)
            item.setString("<img src=\"https://example.com/photo.png\">", forType: .html)
            item.setData(pngHeader, forType: .png)
            try check(board.writeObjects([item]), "write web image item")

            try check(CageSharedClipboard.text(board) == nil, "web image with HTML and URL must stay image")
        }

        // 4. Pure Office picture/shape copy (Object-Descriptor + TIFF, no plain text) must remain an image.
        do {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            let item = NSPasteboardItem()
            item.setData(tiffHeader, forType: .tiff)
            item.setData(Data([1, 2, 3]), forType: objDesc)
            try check(board.writeObjects([item]), "write Office picture item")

            try check(CageSharedClipboard.text(board) == nil, "Office picture without plain text must stay image")
        }

        // 5. Plain text copy continues to read as text and is not treated as rich text.
        do {
            let board = makeBoard()
            defer { board.releaseGlobally() }
            board.setString("plain hello", forType: .string)
            try check(CageSharedClipboard.text(board) == "plain hello", "plain text reads normally")
            try check(!CageSharedClipboard.shouldPreserveHostRichText(board, incomingText: "plain hello"), "plain text is not rich text")
        }

        print("PASS: macOS clipboard image recovery, file and text priority, lazy providers, revision changes and host preservation")
    }
}
