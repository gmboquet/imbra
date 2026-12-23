// Offline OCR using Vision. Set IMBRA_GATEWAY_RECOGNISER to the compiled executable.
import Foundation
import Vision
import AppKit

// tesseract's argv: <image> <out|-> [-l lang] [--psm n] [--user-words f] [tsv]
let args = CommandLine.arguments
guard args.count > 1 else {
    FileHandle.standardError.write("usage: apple-vision <image> - [-l lang] [--psm n] tsv\n".data(using: .utf8)!)
    exit(2)
}
let path = args[1]

// `--version` is how the runtime decides an engine answers at all.
if args.contains("--version") || args.contains("-v") {
    print("apple-vision \(ProcessInfo.processInfo.operatingSystemVersionString) (Vision.framework)")
    exit(0)
}

guard let image = NSImage(contentsOfFile: path),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    FileHandle.standardError.write("could not read image at \(path)\n".data(using: .utf8)!)
    exit(1)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
do {
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])
} catch {
    FileHandle.standardError.write("recognition failed: \(error)\n".data(using: .utf8)!)
    exit(1)
}

let width = CGFloat(cg.width)
let height = CGFloat(cg.height)
// The exact column order tesseract writes, so the existing parser needs no special case.
print("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext")

var line = 0
for observation in request.results ?? [] {
    guard let candidate = observation.topCandidates(1).first else { continue }
    line += 1
    var word = 0
    // Vision reports a box per observation, not per word. The words of one line share its vertical
    // extent and are laid across it by character count -- an approximation, and a stated one: it is
    // right about which line a word is on and roughly right about where along it, which is what
    // grouping labels into names needs.
    let box = observation.boundingBox
    let lineLeft = box.minX * width
    let lineWidth = box.width * width
    let top = (1 - box.maxY) * height
    let lineHeight = box.height * height
    let text = candidate.string
    let characters = max(1, text.count)
    var offset = 0
    for piece in text.split(separator: " ") {
        word += 1
        let start = lineLeft + lineWidth * CGFloat(offset) / CGFloat(characters)
        let span = lineWidth * CGFloat(piece.count) / CGFloat(characters)
        offset += piece.count + 1
        // Vision's confidence is 0...1 per observation; tesseract's column is 0...100 per word.
        let confidence = Int((candidate.confidence * 100).rounded())
        print("5\t1\t1\t1\t\(line)\t\(word)\t\(Int(start))\t\(Int(top))\t\(Int(span))\t\(Int(lineHeight))\t\(confidence)\t\(piece)")
    }
}
