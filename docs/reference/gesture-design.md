# Phone gestures without drawn lines

lazysh draws no line, grip or handle to mark where an edge swipe starts
([#2010](https://github.com/mihazs/lazysh/issues/2010)). The swipes, their
preferences and the typing guards are described in
[Session gestures](../how-to/use-session-gestures.md).

## Why this treatment

| Considered | Outcome |
| --- | --- |
| Lines or grips on the terminal | Removed. They cover terminal content, and in handle mode each one also took the touches under it. |
| Transient feedback on interaction | Rejected: nothing is visible before the first swipe, and it gives no keyboard or screen-reader alternative. |
| Restoring the top bar | Available as **Show the top bar on phones**, not the default: it costs a full row. |
| A gesture tour plus an optional action bar | Chosen. The tour teaches the swipes without taking terminal space; the bar gives named 44 px single-tap buttons to people who want them. |

- **First visit:** the tour opens once, after the first connected session.
- **Later:** **Preferences → Gestures** (under Help) or **Gesture tour** on the
  **Connections** tab of the side menu.
- **Single taps:** **Show the action bar on phones**, off by default. It comes
  back by itself with **Screen reader** on or an edge swipe switched off.
- **Reduced motion:** the tour shows still pictures with an arrow.
- **Home strip:** the bar is the window's last row, so under gesture navigation
  its lower part lies in the strip the system keeps for Home. It stays there: a
  tap in that strip reaches the app (checked on an API 36 emulator), and padding
  the bar out of it would take another 24 dp from the terminal.

## Before and after

Simulated phone windows in Chromium with the One UI gesture insets, in the dark
`forest` and light `paper` themes. **Before** is the release that still drew the
lines (with **Show gesture lines** on); **after** is the default, then the
action bar turned on. The keyboard case is a shortened window, not a real
keyboard, and the 900 dp landscape window uses the wide layout, which has no
edge swipes. None of these is a capture from a physical device.

### 415 × 900

![Before and after at 415 by 900](gesture-design/415x900.png)

### 360 × 780

![Before and after at 360 by 780](gesture-design/360x780.png)

### Keyboard open (415 × 560)

![Before and after with the keyboard's window height](gesture-design/415x560-keyboard.png)

### Landscape (900 × 415)

![Before and after in landscape](gesture-design/900x415-landscape.png)

### Android emulator

The current build on an API 36 AOSP emulator with the soft keyboard open, under
gesture and three-button navigation: the system's own navigation indicator and
buttons stay, and the action bar sits above the keyboard.

![Android emulator, default and with the action bar](gesture-design/android-emulator.png)
