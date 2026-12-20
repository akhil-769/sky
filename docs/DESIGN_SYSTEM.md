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

**Cursive everywhere** (on by default): buttons, labels, body, messages and inputs use
handwritten faces (Dancing Script for h3/buttons, Caveat for text, scaled up for its small
x-height; labels drop uppercase tracking). It can be switched off in Settings → Appearance
for plain, extra-readable text.

**Headline style** (Settings → Appearance) restyles the big titles (mega, h1, h2):
**Script** (Pacifico, default) · **Serif italic** (Playfair Display) · **Handwritten** (Caveat) · **Grotesk** (Space Grotesk).
With Cursive everywhere off, buttons, labels, body and UI text use Space Grotesk / Inter.

Body sizes follow the in-app text size (4 steps) and the OS font scale (capped at 1.8×).
Chat fonts per conversation: Inter, Space Grotesk, DM Sans, or the script faces Dancing Script, Caveat, Playfair Italic and Pacifico. Each font has a size scale and script fonts get taller lines, so every option reads at the same optical size.

## App themes (`themes.ts`)
Five complete themes, each with a narrow palette:
**Nightbloom** (default: slate-teal night, magenta bloom, deep teal, plum) · **Midnight** (navy, lime, electric) · **Voltage** (deep violet, pink, lime) ·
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
| Onboarding | Navy stage, drifting shapes; Ghost step flips to full lime |
| Home | Wordmark, lime Ghost pill, editorial list with expiry rings, no online dots |
| Chat | Personality wallpaper, asymmetric bubbles with a sharp tail, expiry ring per message |
| People | Asymmetric tile grid (QR / pairing / requests) |
| Settings | Numbered sections, hard rules, profile slab |
| Vault | Its own room: lavender paper, ink, index numbers, rubber stamp |
| Vibe | Black, lime, oversized "VIBE", live waveform |

## SKY Self style
"Cut-paper": flat fills, a 3px ink outline, a hard 6px offset shadow, round friendly
geometry. Fully original, drawn in SVG from a config. Inclusive by default: 12 skin
tones, 3 body types, 3 ages, hijab, turban, bindi, kurta, saree, hearing aid, wheelchair.
Randomise never changes religious headwear, mobility or hearing choices.

## Motion
Springs for presses and the tab slab; gentle float on the avatar and ghost; message
entry effects (pop, bounce). Everything respects **Reduce Motion** (follow the phone, or
force on/off): floats freeze, springs become instant, entry effects are skipped.

## Honesty components
- `Tag`: **Works now** (solid) · **Prototype** (dashed) · **Phase N** (muted).
- `PhaseSheet`: an unbuilt feature opens a sheet explaining what it will do and when.
  No dead buttons, no fake success.

## Accessibility
Roles and labels on every control, ≥44 px touch targets, selected/checked states, no
colour-only meaning (tags carry text), dark and light themes, scalable text.
