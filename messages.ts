// The gating plugin's texts people read: its ticks' labels and its kind's title.

import { gatingPlugin } from "./plugin.ts";

export const messages = gatingPlugin.messages({
	en: {
		kindTitle: "Gate",
		tickRead: "Read",
		tickAdmin: "Admin",
		providerTitle: "Gate",
		view: "Gate",
		trusteePk: "Trustee key",
		payTo: "Pays to",
		price: "Price",
		notProvisioned: "(not provisioned)",
		provisionTrustee: "Provision trustee",
		configureDemoDefaults: "Configure (demo defaults)",
	},
});
