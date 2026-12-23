// The gate kind's web facet: an admin screen only (provision the trustee key, configure demo defaults in one
// click) -- the claim/redeem UI is a separate, later piece of work (it's meant to be used by someone with no Pi
// session of their own, likely a standalone page under the join prefix, closer to the invite page than to an
// ordinary thing's view). This screen exists to do the one-time admin setup by hand once (no text inputs: one
// button writes a fixed, demo-appropriate configuration, since this isn't meant to be the real admin UI yet).

import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, Translations } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	KeyIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { GateKind, GateView } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, GateKind, {
		title: messages.message("kindTitle"),
		icon: KeyIcon,
		views: [
			{
				id: GateView,
				title: messages.message("view"),
				area: "main",
				component: GateScreen,
				read: ["trustee-pk", "pay-to", "price"],
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

function GateScreen({ held }: ThingViewProps<typeof GateKind, ["trustee-pk", "pay-to", "price"]>) {
	const data = held.data;
	const admin = held.can.admin; // undefined without Admin
	const action = useAction(held);
	const { t } = useMessages(messages);
	return (
		<Stack gap="small">
			<Text>
				{t("trusteePk")}: {data["trustee-pk"] || t("notProvisioned")}
			</Text>
			<Text>
				{t("payTo")}: {data["pay-to"] || t("notProvisioned")}
			</Text>
			<Text>
				{t("price")}: {data.price}
			</Text>
			{admin !== undefined && (
				<>
					<Button pending={action.pending} onClick={() => action.run((ctx) => admin.provisionTrustee({}, ctx))}>
						{t("provisionTrustee")}
					</Button>
					<Button
						pending={action.pending}
						onClick={() =>
							action.run(async (ctx) => {
								const { trusteePk } = await admin.provisionTrustee({}, ctx); // idempotent: returns the existing key
								await admin.configure(
									{ payTo: trusteePk, price: "5", targetPlace: PI_WORKSPACE, grantRole: "participant" },
									ctx,
								);
							})
						}
					>
						{t("configureDemoDefaults")}
					</Button>
				</>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
