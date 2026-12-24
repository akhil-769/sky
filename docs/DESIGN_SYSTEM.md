# SKY — Design system

**Direction:** experimental editorial × Gen Z social. Type does the heavy lifting; icons
are rare. Compositions are asymmetric, with big headlines, numbered section rules
("01 — ACCOUNT"), floating pills and hard offset shadows. No glassmorphism, no stock
purple gradients, no card-on-card dashboards.

## Brand
- **Wordmark:** lowercase `sky` + an accent dot. The dot is the brand and changes with the theme.
- **Voice:** short, warm, direct, a little dry. Never fear-based. Honest about limits.
  Examples: "Say it. Let it go." · "You start invisible." · "Write this down. On paper."

## Tokens (`src/ui/theme/tokens.ts`)
| Role | Value |
|---|---|
| Midnight navy | `#070B1F` / `#0E1433` / `#18204A` |
| Electric blue | `#2E5BFF` |
| Deep violet | `#5B2BD9` |
| Neon lime | `#C8FF2E` |
| Bubblegum pink | `#FF5FA2` |
| Lavender | `#C9B8FF` |
| Soft white | `#F4F2EC` |
| Nightbloom magenta | `#B8287A` |
| Plum | `#5C2A3E` |
| Deep teal | `#1D4E4F` |
| Slate | `#22303A` |
| Charcoal | `#2B2D33` |
| Ink | `#0B0D17` |

Spacing: 2 · 4 · 8 · 12 · 16 · 24 · 32 · 48 · 72. Radii: 6 · 14 · 24 · pill.

## Typography
| Variant | Font | Size/LH |
|---|---|---|
| mega | Space Grotesk Bold | 68/64, −3 tracking |
| h1 | Space Grotesk Bold | 42/42 |
| h2 | Space Grotesk Bold | 28/30 |
| h3 | Space Grotesk Medium | 20/24 |
| body / bodyStrong | Inter Regular / SemiBold | 16/23 |
| small | Inter Regular | 13/18 |
| label | Space Grotesk Medium, uppercase, +1.6 tracking | 11/14 |
| mono | Space Grotesk Medium, tabular numbers | 13/16 |

**Cursive everywhere** (off for new installs since the redesign; saved settings are kept): buttons, labels, body, messages and inputs use
handwritten faces (Dancing Script for h3/buttons, Caveat for text, scaled up for its small
x-height; labels drop uppercase tracking). It can be switched off in Settings → Appearance
for plain, extra-readable text.

**Headline style** (Settings → Appearance) restyles the big titles (mega, h1, h2):
**Script** (Pacifico) · **Serif italic** (Playfair Display) · **Handwritten** (Caveat) · **Grotesk** (Space Grotesk, default).
With Cursive everywhere off, buttons, labels, body and UI text use Space Grotesk / Inter.

Body sizes follow the in-app text size (4 steps) and the OS font scale (capped at 1.8×).
Chat fonts per conversation: Inter, Space Grotesk, DM Sans, or the script faces Dancing Script, Caveat, Playfair Italic and Pacifico. Each font has a size scale and script fonts get taller lines, so every option reads at the same optical size.

## App themes (`themes.ts`)
Five complete themes, each with a narrow palette:
**Midnight** (default: navy, lime, electric) · **Nightbloom** (slate-teal night, magenta bloom, deep teal, plum) · **Voltage** (deep violet, pink, lime) ·
**Paper** (soft white, navy ink, electric) · **Bubble** (pink paper, plum, violet).

## Chat personalities
Nightbloom · Plum · Midnight · Bubblegum · Cyber · Minimal · Sunset · Dreamy · Chaos. Each defines
background, a default wallpaper, bubble colours, tail
sharpness and roundness. Set per chat, visible only to you.

**Background symbols** can be chosen per chat, independently of the personality:
hearts, stars, moons, sparkles, flowers, clouds, bolts, music notes, ghosts, smileys,
blooms, leaves, cherries, butterflies, bugs, crowns, diamonds, mushrooms, paws, flames,
planets, eyes,
plus dots, grid, stripes, rings and plain. All are drawn SVG patterns (two symbols per
tile, different sizes and angles) in the personality's low-contrast pattern colour, so
messages stay readable.

## Screen characters
| Screen | Character |
|---|---|
| Onboarding | Cut-paper shapes that travel from step to step; one fixed main button; Ghost step flips to full lime |
| Home | Wordmark and ghost, unread first and larger (the first on paper), expiry rings, no online dots |
| Chat | Personality wallpaper, asymmetric bubbles with a sharp tail, expiry ring per message |
| People | A tilted QR ticket; requests stand out only when someone is waiting |
| Settings | Profile slab, then Account, Privacy, Security, On this phone, Leave |
| Vault | Its own room: doors part after unlocking, lavender paper, ink, rubber stamp |
| Vibe | Black, lime, oversized "VIBE"; the waveform is drawn from the real buzz timings and plays once |

## SKY Self style
"Cut-paper": flat fills, a 3px ink outline, a hard 6px offset shadow, round friendly
geometry. Fully original, drawn in SVG from a config. Inclusive by default: 12 skin
tones, 3 body types, 3 ages, hijab, turban, bindi, kurta, saree, hearing aid, wheelchair.
Randomise never changes religious headwear, mobility or hearing choices.

## Motion (`src/ui/motion.ts`)
One small vocabulary, used everywhere. Paper has weight: it presses down, lands and stops.

- **Press:** controls squash slightly; main buttons (`PaperPress`) press onto their hard shadow; stickers tilt as if peeling.
- **Arrive:** screens, messages and stamps come in once. Only messages that are new animate, never history or scrolling back.
- **Time:** each message has its own countdown and wakes only when its label changes, so an idle chat does no work.
  The ring turns pink near the end, and the message lifts away as it expires.
- **Meaning:** the ghost is see-through while nobody can see you and fills in when you share something.
- **No endless loops** except the typing and loading dots, which leave with their cause.

Rules: animate only `transform` and `opacity`; no glows, blurs or gradients. **Reduce Motion** (follow the
phone, or force on/off) shows everything in place.

## Honesty components
- `Tag`: used only when something is *not* live: **Prototype** (dashed) · **Phase N** (muted).
- `HowItWorks`: the longer explanation, one tap away.
- `PhaseSheet`: an unbuilt feature opens a sheet explaining what it will do and when.
  No dead buttons, no fake success.

## Accessibility
Text contrast of at least 4.5:1 in every theme and chat personality is enforced by `__tests__/themes.test.ts`.
Roles and labels on every control, ≥44 px touch targets, selected/checked states, no
colour-only meaning (tags carry text), dark and light themes, scalable text.
