"use client";

import { Avatar, AvatarFallback } from "@site-saathi/ui/components/avatar";
import { Button, buttonVariants } from "@site-saathi/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@site-saathi/ui/components/dropdown-menu";
import { Skeleton } from "@site-saathi/ui/components/skeleton";
import { initials } from "@site-saathi/ui/lib/initials";
import { LogOutIcon, UserRoundIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { authClient } from "@/lib/auth-client";

export function UserMenu() {
  const t = useTranslations("nav.userMenu");
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();

  if (isPending) {
    return <Skeleton className="size-12 rounded-full" />;
  }

  if (!session) {
    return (
      <Link href="/login" className={buttonVariants({ variant: "outline" })}>
        {t("signIn")}
      </Link>
    );
  }

  const { name, email } = session.user;
  const letters = initials(name);
  // The name starts with the letters the avatar shows (WCAG 2.5.3, label in name); the icon has no text.
  const triggerLabel =
    letters !== ""
      ? t("triggerInitials", { initials: letters, name })
      : name
        ? t("trigger", { name })
        : t("triggerNoName");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon" className="rounded-full" aria-label={triggerLabel} />}
      >
        <Avatar>
          <AvatarFallback>{letters || <UserRoundIcon aria-hidden="true" />}</AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
            <span className="text-sm text-muted-foreground">{t("signedInAs")}</span>
            <span className="truncate text-base font-semibold text-heading">{name}</span>
            <span className="truncate text-sm text-foreground">{email}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            variant="destructive"
            onClick={() => {
              authClient.signOut({
                fetchOptions: {
                  onSuccess: () => {
                    router.push("/login");
                  },
                },
              });
            }}
          >
            <LogOutIcon aria-hidden="true" />
            {t("signOut")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
