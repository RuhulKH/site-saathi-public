---
name: sitesaathi-design-system
source: image (docs/specs/_root/0002-design-system-ui-foundation/design-board.jpg)
character: "Calm, trustworthy navy on near white, built for counter staff in daylight and buyers on low end phones. Dense with real information but never cramped: big tap targets, tabular money, and plot statuses you can read without seeing color."
tokens: "real values live in packages/ui/src/styles/globals.css; read them there, never duplicated here"
contrast: "verified by `bun run check:contrast` (packages/ui); the generated table is at the end of this file"
---

# SiteSaathi design system

The decision behind this file is [spec 0002](../../docs/specs/_root/0002-design-system-ui-foundation/index.md). Where this file and the spec disagree, the spec wins; fix this file.

## Sources of truth

| What | Where |
|---|---|
| Every color, radius, shadow, type size, spacing, and breakpoint value | `packages/ui/src/styles/globals.css` |
| Plot status letters, pattern shapes, and token names | `packages/ui/src/lib/plot-status.ts` |
| Every user visible string | `packages/i18n/messages/en-IN/<area>.json` |
| Money, date, time, area, and phone formatting | `packages/i18n/src/format.ts` |
| The look and composition | the design board (link in the front matter) |
| What each component looks like in every state | `/dev/ui` in development |

## Build mandate

You are a senior product designer shipping SiteSaathi. Every screen ships as a complete product surface: the wordmark or the app shell, real product copy from the message files, a considered layout with hierarchy, every state (loading, empty, error), and supporting content where the page warrants it. Never a lone form on an empty page, never a raw table without a header, never default browser styling. Follow the design board for look and composition; where the board conflicts with accessibility, accessibility wins (the claim green and the Owner share violet are darker than the board, plot fills carry patterns, inputs have darker boundaries).

## Character and direction

- **Navy and slate.** Navy (`primary`) carries the brand, the main action on a screen, links, focus rings, and the desktop sidebar. Everything else is a slate ladder on a near white page. Cards are white with a hairline border and one soft shadow.
- **Plot status is the hero color.** The seven status fills are the only saturated colors that appear in quantity. Keep everything around them quiet so the map and status board read at a glance.
- **Money is typography.** Amounts are tabular, bold, and large where they matter (the 40px amount display at the counter), always in Indian grouping with the `₹` sign.
- **Built for touch first.** Every control is at least 48 by 48. Counter staff use tablets; buyers use phones.
- **Light screens only.** The one dark surface is the venue launch display, scoped with `data-theme="venue"` on its container.

## Composition patterns

- **App shell.** Phone (under 768px): a bottom bar with at most five items, the rest in a "More" sheet. Tablet (768px to 1279px): an icon rail with a tooltip and an accessible name per icon. Desktop (1280px and up): the navy sidebar, always expanded. The shell switches with CSS media queries only, so the server render already matches. Items come from the nav config in `apps/web/src/components/shell/nav-config.ts`.
- **Page header.** Each screen opens with `PageHeader`: one `h1`, an optional supporting line, and the screen's primary actions on the right (stacked under the title on phones).
- **Auth.** A two pane layout from 768px: the navy brand panel (wordmark, value points, a slice of the status palette) beside the form card. On phones, the wordmark sits above the form.
- **Counter (tablet).** A split view: the buyer list on the left, the cash entry card on the right, with the amount display at the top and the primary action at the bottom.
- **Plot details.** A bottom sheet on phones, a side sheet from 768px.
- **Lists and tables.** A table from 768px; under 768px each row becomes a card (title, then meta lines) and sorting moves to a sort select above the cards. Each column's meta says `mobile: "title" | "meta" | "hidden"`.
- **Venue display (#25).** Dark scope, the map large, a live feed on the right, a big countdown. Built with its feature, from these tokens.

## Plot statuses

A status is never shown by color alone. Each has a fill, a pattern, a letter, and a word.

| Status | Letter | Pattern | Word (message key) |
|---|---|---|---|
| Available | A | none (solid) | `status.available` |
| Held | H | diagonal stripes, 45° | `status.held` |
| Booked | B | diagonal cross hatch | `status.booked` |
| Reserved | R | dots | `status.reserved` |
| Owner share | O | vertical stripes | `status.ownerShare` |
| Not for sale | N | wide diagonal hatch, the other way | `status.notForSale` |
| Blocked | X | horizontal bars | `status.blocked` |

- Pattern lines sit a fixed OKLCH lightness step (0.12) away from the label color: lighter than the fill when the label is ink, darker when it is white. So a pattern line never lowers the label's contrast.
- Every plot tile and map shape draws the `plot-outline` boundary, because the green and amber fills alone do not reach 3:1 against the page. Use the `plot-surface` utility with `data-plot-status="<key>"`; it paints the fill, pattern, label color, and outline.
- Inside a tile or map shape, the label is the plot number only. The letter appears in badges, lists, the legend, and the tap sheet, and beside the number in forced colors mode (where patterns disappear).
- The map (#9) reuses the same patterns through `StatusPatternDefs` (`fill="url(#plot-pattern-<key>)"`).
- Status labels always go through `STATUS_MESSAGE_KEYS` in `apps/web/src/i18n/status-keys.ts`. Never build a message key from a template string.

## Color usage rules

- Components use tokens only (`bg-primary`, `text-muted-foreground`, `border-input`). No raw hex and no arbitrary color values in `apps/web` or `packages/ui` components.
- **Primary (navy)**: the one main action per screen, links, the checked state of controls, focus rings.
- **Claim (green)**: only the action that claims a plot (Reserve, Select, Book). Never decoration, never a success message.
- **Warning (amber)** shares Held's amber. Every warning carries an icon and words, never color alone (the live "just taken" banner has the lightning icon and the plot number).
- **Destructive (red 700)**: destructive actions and error text. Errors always carry an icon and words.
- **Boundaries**: hairline `border` for cards and dividers (decorative). Inputs and checkboxes use `input`, which reaches 3:1 because the boundary is what marks the control. Outline buttons keep the hairline border; their text identifies them.
- **Navy surfaces** (`data-surface="navy"`): the sidebar and brand panels. The scope swaps text to light and the focus ring to white.

## Type

- Inter, self hosted, normal style only; Noto Sans Devanagari and Noto Sans Gujarati are named as system fallbacks for later languages (no Noto files load in v1).
- Body `text-base` (16px). Secondary `text-sm` (14px) is the smallest normal text. `text-xs` (12px) only for legal fine print.
- Headings: `text-lg`, `text-xl`, `text-2xl`, `text-3xl` (18 to 30px), bold or semibold, in `heading`.
- The amount display is `text-amount` (40px, bold) with `tabular-nums`.
- Money, tables, and timers use `tabular-nums` so digits line up.

## Money, dates, and areas

- Money is whole paise (`bigint`) all the way to the formatter. `MoneyText` defaults to `full` (`₹12,50,000`, paise only when not zero).
- `short` (`₹12.5 L`, `₹1.25 Cr`) is allowed only in `PlotTile`, tooltips, and dashboard tiles. Never on receipts, ledgers, exports, or money inputs. A lint rule enforces this with #2.
- `receipt` (always two decimals) in `ReceiptLayout` and ledgers.
- Dates and times always render in India time: `24 Oct 2026`, `3:45 PM`, `24 Oct 2026, 3:45 PM`.
- Areas: `1,200 sq ft`, with the unit label from messages.

## Component and usage rules

Do:
- Give every interactive element a hit area of at least 48 by 48 (`h-hit`, `size-hit`, or the `hit-area` utility for a smaller visual). Links inside running paragraph text are the only exception (24 by 24).
- Use the `focus-ring` utility (or the component's built in ring) on anything focusable.
- Build forms from `FieldGroup`, `Field`, `FieldLabel` (with `required`), `FieldDescription`, and `FieldError`; tie errors to controls with `aria-describedby`.
- Use `Button loading` for pending actions, with the loading label as its text.
- Put toasts bottom center above the bottom bar on phones and top right from 768px; errors stay until dismissed.
- Keep `packages/ui` free of copy: every component takes its text as props from `apps/web`.

Don't:
- Use `MoneyText mode="short"` outside tiles, tooltips, and dashboard tiles.
- Switch layouts with a JavaScript viewport hook; use CSS media queries.
- Add a dark theme to app screens; dark tokens exist only inside the venue scope.
- Show a status, an error, or a warning by color alone.

## Responsive and accessibility direction

- Breakpoints: phone under 768px (`md`), tablet 768px to 1279px, desktop 1280px and up (`xl`).
- WCAG 2.2 AA everywhere. Contrast is checked by `bun run check:contrast`; disabled controls are exempt, as WCAG allows.
- Animations stop or shorten under `prefers-reduced-motion` (a global rule in `globals.css`).
- Forced colors (Windows high contrast): tiles keep their outline and show the status letter beside the number.
- `<html lang="en-IN">`; every string comes from the message files, ready for translation.
- Date input: the native picker on touch (`pointer: coarse`, which includes the counter tablets), the calendar popover with a mouse or trackpad.

## Print

- `ReceiptLayout` prints on one A5 portrait page (10mm margins, 11pt body) through the named page `receipt`.
- The app shell and every button carry `print:hidden`; status chips keep their colors and patterns with `print-color-adjust: exact`.
- Long fields (buyer name, plot description, site address) wrap to two lines, then truncate.

## Contrast

<!-- contrast-table:start -->
_Generated by `bun run check:contrast` from `src/styles/globals.css`. Do not edit by hand._

**App screens**

| Pair | Foreground | Background | Ratio | Minimum | Result |
|---|---|---|---|---|---|
| Body text on the page | `--foreground` #334155 | `--background` #f8fafc | 9.90:1 | 4.5:1 | pass |
| Body text on cards | `--card-foreground` #334155 | `--card` #ffffff | 10.35:1 | 4.5:1 | pass |
| Headings on the page | `--heading` #0f172a | `--background` #f8fafc | 17.06:1 | 4.5:1 | pass |
| Headings on cards | `--heading` #0f172a | `--card` #ffffff | 17.85:1 | 4.5:1 | pass |
| Secondary text on the page | `--muted-foreground` #607086 | `--background` #f8fafc | 4.83:1 | 4.5:1 | pass |
| Secondary text on cards | `--muted-foreground` #607086 | `--card` #ffffff | 5.05:1 | 4.5:1 | pass |
| Secondary text on muted fills | `--muted-foreground` #607086 | `--muted` #f1f5f9 | 4.61:1 | 4.5:1 | pass |
| Menu text on popovers | `--popover-foreground` #334155 | `--popover` #ffffff | 10.35:1 | 4.5:1 | pass |
| Links on the page | `--primary` #1e3a8a | `--background` #f8fafc | 9.90:1 | 4.5:1 | pass |
| Links on cards | `--primary` #1e3a8a | `--card` #ffffff | 10.36:1 | 4.5:1 | pass |
| Primary button | `--primary-foreground` #ffffff | `--primary` #1e3a8a | 10.36:1 | 4.5:1 | pass |
| Primary button, hover | `--primary-foreground` #ffffff | `--primary-hover` #172e6e | 12.71:1 | 4.5:1 | pass |
| Claim button | `--claim-foreground` #ffffff | `--claim` #047857 | 5.48:1 | 4.5:1 | pass |
| Claim button, hover | `--claim-foreground` #ffffff | `--claim-hover` #065f46 | 7.68:1 | 4.5:1 | pass |
| Secondary button | `--secondary-foreground` #0f172a | `--secondary` #f1f5f9 | 16.30:1 | 4.5:1 | pass |
| Secondary button, hover | `--secondary-foreground` #0f172a | `--border` #e2e8f0 | 14.48:1 | 4.5:1 | pass |
| Outline and ghost button, hover | `--heading` #0f172a | `--muted` #f1f5f9 | 16.30:1 | 4.5:1 | pass |
| Destructive button | `--destructive-foreground` #ffffff | `--destructive` #b91c1c | 6.47:1 | 4.5:1 | pass |
| Destructive button, hover | `--destructive-foreground` #ffffff | `--destructive-hover` #991b1b | 8.31:1 | 4.5:1 | pass |
| Selected item | `--accent-foreground` #1e3a8a | `--accent` #eff6ff | 9.52:1 | 4.5:1 | pass |
| Tooltip | `--card` #ffffff | `--heading` #0f172a | 17.85:1 | 4.5:1 | pass |
| Calendar today, avatar initials | `--accent-foreground` #1e3a8a | `--accent` #eff6ff | 9.52:1 | 4.5:1 | pass |
| Switch off track against cards | `--input` #7a8699 | `--card` #ffffff | 3.69:1 | 3:1 | pass |
| Switch on track against cards | `--primary` #1e3a8a | `--card` #ffffff | 10.36:1 | 3:1 | pass |
| Error text on cards | `--destructive-text` #b91c1c | `--card` #ffffff | 6.47:1 | 4.5:1 | pass |
| Error text on the page | `--destructive-text` #b91c1c | `--background` #f8fafc | 6.18:1 | 4.5:1 | pass |
| Error alert | `--destructive-text` #b91c1c | `--destructive-surface` #fef2f2 | 5.91:1 | 4.5:1 | pass |
| Warning badge | `--warning-foreground` #0f172a | `--warning` #f59e0b | 8.31:1 | 4.5:1 | pass |
| Warning alert (live alert) | `--warning-text` #92400e | `--warning-surface` #fffbeb | 6.84:1 | 4.5:1 | pass |
| Warning text on cards | `--warning-text` #92400e | `--card` #ffffff | 7.09:1 | 4.5:1 | pass |
| Success badge | `--success-foreground` #ffffff | `--success` #047857 | 5.48:1 | 4.5:1 | pass |
| Success alert | `--success-text` #047857 | `--success-surface` #ecfdf5 | 5.21:1 | 4.5:1 | pass |
| Success text on cards | `--success-text` #047857 | `--card` #ffffff | 5.48:1 | 4.5:1 | pass |
| Info badge | `--info-foreground` #ffffff | `--info` #1d4ed8 | 6.70:1 | 4.5:1 | pass |
| Info alert | `--info-text` #1d4ed8 | `--info-surface` #eff6ff | 6.16:1 | 4.5:1 | pass |
| Info text on cards | `--info-text` #1d4ed8 | `--card` #ffffff | 6.70:1 | 4.5:1 | pass |
| Focus ring against the page | `--ring` #1e3a8a | `--background` #f8fafc | 9.90:1 | 3:1 | pass |
| Focus ring against cards | `--ring` #1e3a8a | `--card` #ffffff | 10.36:1 | 3:1 | pass |
| Input boundary against the page | `--input` #7a8699 | `--background` #f8fafc | 3.52:1 | 3:1 | pass |
| Input boundary against cards | `--input` #7a8699 | `--card` #ffffff | 3.69:1 | 3:1 | pass |
| Checked control fill against cards | `--primary` #1e3a8a | `--card` #ffffff | 10.36:1 | 3:1 | pass |
| Plot outline against the page | `--plot-outline` #475569 | `--background` #f8fafc | 7.24:1 | 3:1 | pass |
| Plot outline against cards | `--plot-outline` #475569 | `--card` #ffffff | 7.58:1 | 3:1 | pass |

**Navy surface (sidebar, brand panel)**

| Pair | Foreground | Background | Ratio | Minimum | Result |
|---|---|---|---|---|---|
| Sidebar text | `--sidebar-foreground` #dbeafe | `--sidebar` #1e3a8a | 8.49:1 | 4.5:1 | pass |
| Sidebar headings and wordmark | `--sidebar-heading` #ffffff | `--sidebar` #1e3a8a | 10.36:1 | 4.5:1 | pass |
| Sidebar secondary text | `--sidebar-muted-foreground` #bfdbfe | `--sidebar` #1e3a8a | 7.29:1 | 4.5:1 | pass |
| Sidebar active item | `--sidebar-accent-foreground` #ffffff | `--sidebar-accent` #2b4ba8 | 7.85:1 | 4.5:1 | pass |
| Sidebar text on the active item | `--sidebar-foreground` #dbeafe | `--sidebar-accent` #2b4ba8 | 6.44:1 | 4.5:1 | pass |
| Focus ring on the sidebar | `--ring` #ffffff | `--sidebar` #1e3a8a | 10.36:1 | 3:1 | pass |
| Focus ring on the active item | `--ring` #ffffff | `--sidebar-accent` #2b4ba8 | 7.85:1 | 3:1 | pass |

**Venue scope (launch display only)**

| Pair | Foreground | Background | Ratio | Minimum | Result |
|---|---|---|---|---|---|
| Venue text | `--foreground` #f8fafc | `--background` #0f172a | 17.06:1 | 4.5:1 | pass |
| Venue text on panels | `--card-foreground` #f8fafc | `--card` #1e293b | 13.98:1 | 4.5:1 | pass |
| Venue headings | `--heading` #ffffff | `--background` #0f172a | 17.85:1 | 4.5:1 | pass |
| Venue secondary text | `--muted-foreground` #94a3b8 | `--background` #0f172a | 6.96:1 | 4.5:1 | pass |
| Venue secondary text on panels | `--muted-foreground` #94a3b8 | `--card` #1e293b | 5.71:1 | 4.5:1 | pass |
| Venue focus ring | `--ring` #ffffff | `--background` #0f172a | 17.85:1 | 3:1 | pass |
| Venue plot outline | `--plot-outline` #94a3b8 | `--background` #0f172a | 6.96:1 | 3:1 | pass |
| Venue plot outline on panels | `--plot-outline` #94a3b8 | `--card` #1e293b | 5.71:1 | 3:1 | pass |

**Plot statuses (light and venue)**

| Pair | Foreground | Background | Ratio | Minimum | Result |
|---|---|---|---|---|---|
| available: label on fill | `--status-available-label` #0f172a | `--status-available` #10b981 | 7.04:1 | 4.5:1 | pass |
| held: label on fill | `--status-held-label` #0f172a | `--status-held` #f59e0b | 8.31:1 | 4.5:1 | pass |
| held: label on pattern lines | `--status-held-label` #0f172a | `--status-held-pattern` #ffd19d | 12.63:1 | 4.5:1 | pass |
| booked: label on fill | `--status-booked-label` #0f172a | `--status-booked` #ef4444 | 4.74:1 | 4.5:1 | pass |
| booked: label on pattern lines | `--status-booked-label` #0f172a | `--status-booked-pattern` #fe8980 | 7.74:1 | 4.5:1 | pass |
| reserved: label on fill | `--status-reserved-label` #ffffff | `--status-reserved` #6b7280 | 4.83:1 | 4.5:1 | pass |
| reserved: label on pattern lines | `--status-reserved-label` #ffffff | `--status-reserved-pattern` #4a505d | 8.09:1 | 4.5:1 | pass |
| owner_share: label on fill | `--status-owner-share-label` #ffffff | `--status-owner-share` #7c3aed | 5.70:1 | 4.5:1 | pass |
| owner_share: label on pattern lines | `--status-owner-share-label` #ffffff | `--status-owner-share-pattern` #5b03bc | 9.62:1 | 4.5:1 | pass |
| not_for_sale: label on fill | `--status-not-for-sale-label` #0f172a | `--status-not-for-sale` #e2e8f0 | 14.48:1 | 4.5:1 | pass |
| not_for_sale: label on pattern lines | `--status-not-for-sale-label` #0f172a | `--status-not-for-sale-pattern` #fffffe | 17.84:1 | 4.5:1 | pass |
| blocked: label on fill | `--status-blocked-label` #ffffff | `--status-blocked` #1e293b | 14.63:1 | 4.5:1 | pass |
| blocked: label on pattern lines | `--status-blocked-label` #ffffff | `--status-blocked-pattern` #050d1d | 19.41:1 | 4.5:1 | pass |
<!-- contrast-table:end -->
