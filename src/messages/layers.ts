/** Each sheet names its history layer (H3) so Forward can open it again after Back closed it and the page moved on. */
export const LAYER = { create: "messages.create", browse: "messages.browse", details: "messages.details", action: "messages.action", emoji: "messages.emoji", forward: "messages.forward", convert: "messages.convert", rowMenu: "messages.rowmenu" } as const;

/** Clicks on the action sheet's scrim, × or actions this soon after it opened are the long press's finger lifting (B5). */
export const SHEET_CLICK_GRACE_MS = 400;
