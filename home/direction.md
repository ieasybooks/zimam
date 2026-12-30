# Direction

Zimām (زمام) is the lead rope: the one cord you hold to guide something much stronger than you. The page takes its look
from where such cord is made, the dyers' lanes where skeins of wool hang against blue limewash to dry.

- **Feeling:** warm, physical, a bit funny
- **Living thing:** 68 cords, one for each repository in the page's real workspace. They stand for _everything you look
  after_. They hang by their own weight, catch on the visitor's hand, bend round it and slip off, and say which
  repository they are. They tangle, and end up in that hand.
- **One clock:** where the page is decides everything: words, cords, wall. Nothing runs on a timer of its own, so
  nothing can lag, and all of it plays backwards
- **Light:** one sun, upper left, always. Every cord throws a shadow on the wall
- **Color journey:** lapis wall → the wall goes dark under the pile → madder red → dawn pink → pale morning → saffron noon
  → orange → plum → limewash → lapis again. A new color isn't faded in: it soaks across the wall as a dye does, with an
  uneven edge, and the words on it already have their own ink. At the end every pull of the rope dips the wall again
- **Type:** Anybody for the headlines, because its width can be pulled from 50% to 150%. Rakkas, a poster Ruqʿah that keeps
  the hand of the logo, for the Arabic ones. IBM Plex Sans Arabic, the app's own, for the rest
- **Signature move:** all the loose cords are pulled through one ring, and then they write زمام
- **Texture:** twisted wool on lime plaster, one brass ring
- **Quiet parts:** the paragraph about Baghdad, the questions
- **Will not do:** dark purple with glowing glass; a rope or horse vocabulary in labels, menus and buttons; screenshots
  too small to read
- **Arabic:** written from the meaning, not from the English, in plain modern Arabic. A sentence says who does what.
  Vowel marks only where a word could be misread, the English term once in parentheses, and the app's own terms after
  that. A verb is never put right before «زمام» with a noun after it: «يجمع زمام المسائل» reads as "the reins of matters"

## How it's built

The engine is the Living Page kit (`home/kit`): its clock, tracks, words and live demo, and nothing else of it. What this
page adds, all on that clock:

- `src/scroll.ts`: the wheel moves the page in the same frame that draws the cords, so they can't drift apart
- `src/stage.ts`: where the page is, read once a frame, and what the wall is dyed
- `src/lays.ts`: how each cord lies in each scene. A cord is threaded in along its path and drawn out along it
- `src/rope.ts`: rope that bends and never stretches: weight, air, the cord beside it and the visitor's hand. Hanging
  cords are in three rows and can't pass through their neighbors in a row. A cord that's pulled comes out from behind
  the rail, as much as it takes, and is taken in again when it's let go
- `src/yarn.ts`: the wall, the wool and the ring, as the graphics card draws them
- `src/cords.ts`: the five together
