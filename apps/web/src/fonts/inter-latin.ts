import localFont from "next/font/local";

// Inter, self hosted (spec 0002, AC-4): normal style only, two subset files that join into one
// `inter` family through `unicode-range`. This file is Latin; `inter-latin-ext.ts` is Latin
// Extended. Next names the family after the exported constant, so both files export `inter`.
// Files: Fontsource `@fontsource-variable/inter` 5.3.0, SIL OFL (see OFL.txt).
// The font loader reads its arguments at build time, so every value stays a literal.
export const inter = localFont({
  src: "./inter-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-inter",
  declarations: [
    { prop: "font-family", value: "inter" },
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
    },
  ],
});
