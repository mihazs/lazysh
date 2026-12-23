// keys <pid> <input source id> <key>...: brings the app forward, selects the input source and types real key events.
import AppKit
import Carbon

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count >= 2, let pid = pid_t(arguments[0]) else {
    fatalError("usage: keys <pid> <input source id> <key>...")
}
let codes: [String: Int] = [
    "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G,
    "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N,
    "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U,
    "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z, "space": kVK_Space, "return": kVK_Return,
]

func pause(_ seconds: Double) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

let wanted = arguments[1]
let sources = TISCreateInputSourceList(nil, true).takeRetainedValue() as! [TISInputSource]
func identifier(_ source: TISInputSource) -> String {
    Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(source, kTISPropertyInputSourceID)).takeUnretainedValue() as String
}
let switching = identifier(TISCopyCurrentKeyboardInputSource().takeRetainedValue()) != wanted
if switching {
    // An input mode needs its parent input method enabled first.
    for source in sources where wanted.hasPrefix(identifier(source)) { TISEnableInputSource(source) }
    guard let selected = sources.first(where: { identifier($0) == wanted }), TISSelectInputSource(selected) == noErr else {
        fatalError("Cannot select the input source \(wanted)")
    }
    pause(5)
}

// An app takes a new input source when it comes forward, and macOS 14 and later ignore a request from another process to activate
// it: Finder is opened to leave the app and a click on the title bar comes back. Skipped otherwise, to keep a composition open.
if switching || NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
    try! Process.run(URL(fileURLWithPath: "/usr/bin/open"), arguments: ["-a", "Finder"]).waitUntilExit()
    pause(1)
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]
    guard let window = windows.first(where: { $0[kCGWindowOwnerPID as String] as? pid_t == pid && $0[kCGWindowLayer as String] as? Int == 0 }),
          let frame = CGRect(dictionaryRepresentation: window[kCGWindowBounds as String] as! CFDictionary) else {
        fatalError("The app has no window on screen")
    }
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: frame.midX, y: frame.minY + 14), mouseButton: .left)!.post(tap: .cghidEventTap)
        pause(0.1)
    }
    pause(1)
}

for name in arguments.dropFirst(2) {
    let control = name.hasPrefix("ctrl-")
    guard let code = codes[control ? String(name.dropFirst(5)) : name] else { fatalError("Unknown key \(name)") }
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down)!
        event.flags = control ? .maskControl : []
        event.post(tap: .cghidEventTap)
        pause(0.12)
    }
}
pause(1)
