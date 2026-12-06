import { useTranslations } from "next-intl";

import { GallerySection, StateLabel } from "./gallery-section";

const FRAMES = [
  { key: "phone", src: "/dev/ui/shell", width: 390, height: 780, scale: 0.6 },
  { key: "role", src: "/dev/ui/shell?role=broker", width: 390, height: 780, scale: 0.6 },
  { key: "tablet", src: "/dev/ui/shell", width: 820, height: 780, scale: 0.5 },
  { key: "desktop", src: "/dev/ui/shell", width: 1280, height: 800, scale: 0.45 },
] as const;

/** Each frame is its own viewport, so the shell's media queries pick the layout for that width. */
export function ShellSection() {
  const t = useTranslations("dev.shell");
  const g = useTranslations("dev.gallery");

  return (
    <GallerySection id="shell" title={g("sections.shell")} description={t("description")}>
      <div className="flex flex-wrap items-start gap-6">
        {FRAMES.map((frame) => (
          <figure key={frame.key} className="flex max-w-full min-w-0 flex-col gap-2">
            <figcaption id={`shell-frame-${frame.key}`}>
              <StateLabel>{t(frame.key)}</StateLabel>
            </figcaption>
            {/* Scrollable on narrow screens, so it takes keyboard focus. */}
            <div
              role="region"
              tabIndex={0}
              aria-labelledby={`shell-frame-${frame.key}`}
              className="focus-ring max-w-full overflow-x-auto rounded-xl"
            >
              <div
                className="relative overflow-hidden rounded-xl border bg-card shadow-card"
                style={{ width: frame.width * frame.scale, height: frame.height * frame.scale }}
              >
                <iframe
                  src={frame.src}
                  title={t("frameTitle", { width: frame.width })}
                  loading="lazy"
                  className="absolute top-0 left-0 origin-top-left border-0"
                  style={{ width: frame.width, height: frame.height, transform: `scale(${frame.scale})` }}
                />
              </div>
            </div>
          </figure>
        ))}
      </div>
    </GallerySection>
  );
}
