# The open-work strip

_With the tiles preview on, the bar under the tiles is the open-work strip: one chip for each thing you have open, so you can get back to it with a click or a key. With the preview off, the workspace tray shows there as before. This is a preview: what works today is below._

## What it shows

The strip lists your open work in the order you opened it:

- **Stories and scratches,** each numbered with the key that shows it: <kbd>⌘1</kbd> for the first, up to <kbd>⌘9</kbd>.
- **Groups,** each by its whole name, after the numbered chips. A group's chip shows the workspace you used last in it.
- **"⌘\ CLI",** always last, even when no CLI is open. It shows or hides the CLI.

The chip for what the tiles show now is the current one.

## Numbers that stay put

A chip keeps its number while it is open. When one closes, its slot shows a muted "⌘‹n› empty" until the next thing you open takes it, so <kbd>⌘3</kbd> still shows the same thing after the second chip closes. Something new takes the lowest empty slot. Numbers last as long as the window: a window you reopen numbers from 1 again.

## More than nine

Past nine numbered chips, the rest fold into a "+N" button before the CLI chip. It opens a menu of what folded in, each row with a story or shell icon; choose one to show it.

## Marks

A chip shows its key, then its name, then its marks:

- **A question mark** when something about it waits on you; a screen reader says "needs you". It is the same set the nav and the workspace header read, so the three always agree.
- **busy** while any of its agents is working.
- **done** once its story has merged, even if it merges while the chip is showing.

## Closing a chip

Click the × at a chip's end, or focus the chip and press <kbd>Delete</kbd>. Closing a story's chip closes its tiles only: its agents keep running, and opening the story again brings its workspace back as you left it. Closing any other chip keeps its terminals running too.

## From the keyboard

The strip is a named region: <kbd>F6</kbd> reaches it after the [pinned edge](pinned-edge.md). Each chip is a button you can Tab to, and a screen reader reads its name, key and marks, such as "431, ⌘1, needs you". Tab skips empty slots. "+N" is a menu: <kbd>Enter</kbd> opens it, the arrow keys move through it, and <kbd>Esc</kbd> closes it.

## With tiles off

The workspace tray shows instead, and <kbd>⌘1</kbd>…<kbd>⌘9</kbd> follow the tray's order as before.
