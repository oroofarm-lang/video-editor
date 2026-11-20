import AppKit

guard let logo = NSImage(contentsOfFile: CommandLine.arguments[1]) else { exit(1) }
let size = NSSize(width: 1024, height: 1024)
let canvas = NSImage(size: size, flipped: false) { _ in
    NSColor(srgbRed: 0.57, green: 0.29, blue: 0.17, alpha: 1).setFill()
    NSBezierPath(roundedRect: NSRect(x: 72, y: 72, width: 880, height: 880), xRadius: 200, yRadius: 200).fill()
    NSColor(srgbRed: 0.973, green: 0.957, blue: 0.945, alpha: 1).setFill()
    NSBezierPath(roundedRect: NSRect(x: 204, y: 204, width: 616, height: 616), xRadius: 120, yRadius: 120).fill()
    let height: CGFloat = 504
    let width = height * logo.size.width / logo.size.height
    logo.draw(in: NSRect(x: (1024 - width) / 2, y: (1024 - height) / 2, width: width, height: height))
    return true
}
guard let tiff = canvas.tiffRepresentation,
      let bitmap = NSBitmapImageRep(data: tiff),
      let png = bitmap.representation(using: .png, properties: [:]) else { exit(2) }
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
