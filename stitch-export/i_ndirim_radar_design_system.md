---
name: "İndirim Radarı — Editorial Deal Discovery"
description: "Gallery-white editorial fashion deal-tracking design system blending Zara's minimalist clarity with Pull&Bear and Bershka's modern e-commerce usability."
---

## Overview

**İndirim Radarı** is a contemporary Turkish fashion deal-tracking web application. Its visual language pairs high-fashion editorial restraint with effortless e-commerce scannability: pure gallery white surfaces, neutral studio backdrops behind 3:4 lookbook photography, sharp 0px–2px geometry, and crisp geometric sans-serif typography with tabular numbers for Turkish Lira (`₺`) pricing.

## Colors

Monochrome black and white anchors the entire interface. One restrained retail sale accent (`sale-red: #DC2626`) is reserved **strictly** for the discount percentage tag (`-%42`), keeping navigation, filters, cards, and metadata calm and distraction-free. Both light mode (default master) and dark mode (for the header theme switcher) are supported.

```yaml
colors:
  sale-red: "#DC2626"
  on-sale-red: "#FFFFFF"
  light:
    primary: "#111111"
    on-primary: "#FFFFFF"
    secondary: "#71717A"
    on-secondary: "#FFFFFF"
    surface: "#FFFFFF"
    on-surface: "#111111"
    surface-studio: "#F5F5F5"
    on-surface-studio: "#111111"
    outline: "#E5E5E5"
    outline-strong: "#111111"
    muted: "#71717A"
  dark:
    primary: "#F5F5F5"
    on-primary: "#0B0B0C"
    secondary: "#A1A1AA"
    on-secondary: "#0B0B0C"
    surface: "#0B0B0C"
    on-surface: "#F5F5F5"
    surface-studio: "#161618"
    on-surface-studio: "#F5F5F5"
    outline: "#232326"
    outline-strong: "#F5F5F5"
    muted: "#A1A1AA"
```

## Typography

Clean geometric sans-serif typography ensures high legibility across Turkish diacritics (`İ`, `ğ`, `ş`, `ü`, `ö`, `ç`) and tabular-numeral price alignment. **Instrument Sans** handles tracked uppercase wordmarks and editorial headings; **Plus Jakarta Sans** handles product titles, filters, and pricing; **Source Code Pro** is available for system status indicators.

```yaml
typography:
  display-lg:
    fontFamily: "Instrument Sans"
    fontSize: 36px
    fontWeight: 600
    lineHeight: 42px
    letterSpacing: -0.02em
  display-lg-mobile:
    fontFamily: "Instrument Sans"
    fontSize: 26px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: "Instrument Sans"
    fontSize: 22px
    fontWeight: 700
    lineHeight: 28px
    letterSpacing: 0.14em
  headline-md:
    fontFamily: "Instrument Sans"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0.04em
  title-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0em
  body-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0em
    fontFeature: '"tnum" 1'
  body-sm:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0em
    fontFeature: '"tnum" 1'
  label-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.06em
    fontFeature: '"tnum" 1'
  label-sm:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.08em
    fontFeature: '"tnum" 1'
  mono-sm:
    fontFamily: "Source Code Pro"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.02em
```

## Layout & Spacing

Desktop layouts use a 4-column fluid grid inside a centered `1440px` max-width container with generous horizontal gutters (`20px–24px`) and deep vertical row spacing (`40px–48px`) so 3:4 product photography breathes like an editorial lookbook. Responsive breakpoints collapse cleanly to 2 columns on tablet/mobile.

```yaml
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  2xl: 48px
```

## Elevation & Depth

Strictly flat gallery architecture. Hierarchy is established exclusively through negative space, 1px `#E5E5E5` structural hairlines, and `#F5F5F5` studio photography surfaces. Drop shadows, frosted glass blurs, and boxed card containers are never used.

## Shapes

Sharp, architectural 0px–2px corners define every rectangle—product frames, discount tags, buttons, and dropdowns. Rounded pill badges and `rounded-xl` boxes are excluded.

```yaml
rounded:
  none: 0px
  DEFAULT: 0px
  xs: 2px
  full: 9999px
```

## Motion & Micro-interaction

Interactions are crisp and immediate (`120ms ease-out`), limited to subtle image zoom on hover, bookmark icon state toggles, and 2px active tab underlines.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  image-hover:
    duration: 300ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

All UI copy is in clear, contemporary Turkish (`Tümü`, `Giyim`, `Ayakkabı`, `En Yeni Düşüş`, `Son Adet`, `Kaydedilenler`). Brand names and wordmarks use tracked uppercase (`ZARA`, `PULL&BEAR`, `BERSHKA`, `FASHFED`, `MAVİ`). Prices use Turkish Lira formatting with dot thousands separators (`₺2.490`) and `tabular-nums`.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Select** → `@components/select.html` — `select-native`, `select-custom`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`

## Do's and Don'ts

- **Do** keep product cards borderless with 3:4 full-bleed images on `#F5F5F5` and a clean 3-line info block directly underneath.
- **Do** reserve `#DC2626` strictly for discount percentage tags (`-%42`).
- **Don't** use heavy cards, drop shadows, `rounded-xl` boxes, pill-button clutter, neon SaaS badges, trading graphs, or scrolling news tickers.
