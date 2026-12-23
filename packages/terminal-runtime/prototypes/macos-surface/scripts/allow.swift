// Presses "Allow" in the permission request on screen: macOS asks before a runner's script may control VoiceOver.
import AppKit

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return value
}

func press(_ element: AXUIElement, depth: Int) -> Bool {
    if attribute(element, kAXRoleAttribute) as? String == kAXButtonRole, attribute(element, kAXTitleAttribute) as? String == "Allow" {
        return AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
    }
    return depth < 6 && (attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains { press($0, depth: depth + 1) }
}

exit(NSWorkspace.shared.runningApplications.contains { press(AXUIElementCreateApplication($0.processIdentifier), depth: 0) } ? 0 : 1)
