"use client";

import { Button } from "@site-saathi/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@site-saathi/ui/components/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@site-saathi/ui/components/tabs";
import { ChevronDownIcon, EyeIcon, FilterIcon, LockIcon, PrinterIcon, SearchIcon, UnlockIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { GallerySection, Specimen } from "./gallery-section";
import { previewState, StateMatrix } from "./state-matrix";

const VARIANTS = ["default", "claim", "secondary", "outline", "ghost", "destructive", "link"] as const;
const BUTTON_STATES = ["default", "hover", "focus", "disabled", "loading"] as const;
const SIMPLE_STATES = ["default", "hover", "focus", "disabled"] as const;

const VARIANT_KEYS = {
  default: { name: "variants.default", label: "labels.default" },
  claim: { name: "variants.claim", label: "labels.claim" },
  secondary: { name: "variants.secondary", label: "labels.secondary" },
  outline: { name: "variants.outline", label: "labels.outline" },
  ghost: { name: "variants.ghost", label: "labels.ghost" },
  destructive: { name: "variants.destructive", label: "labels.destructive" },
  link: { name: "variants.link", label: "labels.link" },
} as const;

const STATE_KEYS = {
  default: "states.default",
  hover: "states.hover",
  focus: "states.focus",
  disabled: "states.disabled",
  loading: "states.loading",
} as const;

const ICON_BUTTONS = [
  { key: "iconLabels.search", icon: SearchIcon },
  { key: "iconLabels.print", icon: PrinterIcon },
  { key: "iconLabels.filter", icon: FilterIcon },
] as const;

export function ActionsSection() {
  const t = useTranslations("dev.actions");
  const g = useTranslations("dev.gallery");

  return (
    <GallerySection id="actions" title={g("sections.actions")}>
      <StateMatrix
        rows={VARIANTS}
        states={BUTTON_STATES}
        rowLabel={(variant) => t(VARIANT_KEYS[variant].name)}
        stateLabel={(state) => g(STATE_KEYS[state])}
        render={(variant, state) => (
          <Button variant={variant} loading={state === "loading"} {...previewState(state)}>
            {state === "loading" ? t("labels.loading") : t(VARIANT_KEYS[variant].label)}
          </Button>
        )}
      />

      <div className="flex flex-col gap-10">
        <Specimen title={t("sizes")}>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm">{t("sizeLabels.sm")}</Button>
            <Button>{t("sizeLabels.default")}</Button>
            <Button size="lg" variant="claim">
              {t("sizeLabels.lg")}
            </Button>
          </div>
        </Specimen>

        <Specimen title={t("icons")}>
          <StateMatrix
            rows={["outline", "ghost"] as const}
            states={SIMPLE_STATES}
            rowLabel={(variant) => t(VARIANT_KEYS[variant].name)}
            stateLabel={(state) => g(STATE_KEYS[state])}
            render={(variant, state) => (
              <div className="flex gap-2">
                {ICON_BUTTONS.map(({ key, icon: Icon }) => (
                  <Button key={key} variant={variant} size="icon" aria-label={t(key)} {...previewState(state)}>
                    <Icon aria-hidden="true" />
                  </Button>
                ))}
              </div>
            )}
          />
        </Specimen>

        <Specimen title={t("menu")}>
          <StateMatrix
            rows={["outline"] as const}
            states={SIMPLE_STATES}
            rowLabel={() => t("menuTrigger")}
            stateLabel={(state) => g(STATE_KEYS[state])}
            render={(_, state) => (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="outline" {...previewState(state)} />}>
                  {t("menuTrigger")}
                  <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-60">
                  <DropdownMenuGroup>
                    <DropdownMenuItem>
                      <EyeIcon aria-hidden="true" />
                      {t("menuItems.view")}
                    </DropdownMenuItem>
                    <DropdownMenuItem>
                      <LockIcon aria-hidden="true" />
                      {t("menuItems.hold")}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem variant="destructive">
                      <UnlockIcon aria-hidden="true" />
                      {t("menuItems.release")}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          />
        </Specimen>

        <Specimen title={t("tabs")}>
          <Tabs defaultValue="map">
            <TabsList>
              <TabsTrigger value="map">{t("tabItems.map")}</TabsTrigger>
              <TabsTrigger value="list" data-preview="hover">
                {t("tabItems.list")}
              </TabsTrigger>
              <TabsTrigger value="ledger" disabled>
                {t("tabItems.ledger")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="map">{t("tabPanels.map")}</TabsContent>
            <TabsContent value="list">{t("tabPanels.list")}</TabsContent>
            <TabsContent value="ledger">{t("tabPanels.ledger")}</TabsContent>
          </Tabs>
          <Tabs defaultValue="list">
            <TabsList variant="line">
              <TabsTrigger value="map" data-preview="focus">
                {t("tabItems.map")}
              </TabsTrigger>
              <TabsTrigger value="list">{t("tabItems.list")}</TabsTrigger>
              <TabsTrigger value="ledger">{t("tabItems.ledger")}</TabsTrigger>
            </TabsList>
            <TabsContent value="map">{t("tabPanels.map")}</TabsContent>
            <TabsContent value="list">{t("tabPanels.list")}</TabsContent>
            <TabsContent value="ledger">{t("tabPanels.ledger")}</TabsContent>
          </Tabs>
        </Specimen>
      </div>
    </GallerySection>
  );
}
