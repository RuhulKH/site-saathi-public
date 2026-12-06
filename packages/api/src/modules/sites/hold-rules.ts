import { refuseWhenClosed } from "./closed";
import type { HoldRulesInput } from "./schema";
import { lockSiteForChange, type SitesContext } from "./status";

// A site's hold rules (spec 0016, AC-11): how long holds last, the fixed token, and the broker hold cap. Every site role
// reads them on Site profile, and the counter reads them to offer Take token and Hold with token.

/** The four `site` columns that hold the rules. */
export const HOLD_RULES_SELECT = {
  holdMinutes: true,
  tokenHoldMinutes: true,
  tokenPaise: true,
  brokerHoldCap: true,
} as const;

/** `sites.profile.holdRules`. A null `tokenPaise` means the site takes no tokens. */
export type HoldRules = {
  holdMinutes: number;
  tokenHoldMinutes: number;
  tokenPaise: bigint | null;
  brokerHoldCap: number;
};

/** The rules from a site row read with `HOLD_RULES_SELECT`. */
export function holdRulesOf(row: HoldRules): HoldRules {
  return {
    holdMinutes: row.holdMinutes,
    tokenHoldMinutes: row.tokenHoldMinutes,
    tokenPaise: row.tokenPaise,
    brokerHoldCap: row.brokerHoldCap,
  };
}

/**
 * `sites.setHoldRules` (spec 0016, AC-11): a builder admin saves the site's hold rules. The site row is taken
 * `FOR NO KEY UPDATE` (`lockSiteForChange`), so the save waits for holds in flight, which read the rules under their
 * `FOR SHARE`, and every hold reads them wholly before or after it. A Closed site is refused. Spec 0006's site trigger
 * records the change under `site.edit`. New rules reach only holds that start or take a token afterwards.
 */
export async function setHoldRules(ctx: SitesContext, input: HoldRulesInput): Promise<{ outcome: "saved" }> {
  const { siteId } = ctx.access;
  await ctx.db.$transaction(async (tx) => {
    const site = await lockSiteForChange(tx, ctx.access);
    refuseWhenClosed(site.status);
    await tx.site.update({ where: { id: siteId }, data: holdRulesOf(input) });
  });
  ctx.log?.set({
    site: {
      siteId,
      holdRules: {
        holdMinutes: input.holdMinutes,
        tokenHoldMinutes: input.tokenHoldMinutes,
        tokenPaise: input.tokenPaise === null ? null : Number(input.tokenPaise),
        brokerHoldCap: input.brokerHoldCap,
      },
    },
  });
  return { outcome: "saved" };
}
