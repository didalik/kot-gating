// The gate's admin screen on page stand-ins (`/v1/testing/page`): the page draws the gate at its address through
// the real page host (the things plugin's `PageView`, this plugin's own page facet, `web.tsx`). An admin sees the
// trustee key/pay-to/price, provisions a trustee key, then configures demo defaults -- each shows live. The view's
// own declared `read` list (`web.tsx`) includes `trustee-pk`, which only the `admin` tick grants (`contract.ts`) --
// so without Admin the whole view goes "Not available", not a degraded read-only display (confirmed live: an
// earlier version of this test wrongly expected a read-only display to survive the downgrade). A refused provision
// says why on the kit's error line. Run with `node --import @earendil-works/pi-roam/v1/testing/page --test
// ./test/gate-view.test.tsx` (the `.tsx`: page stand-ins' own tests).
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, invalid } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { GateKind, GateView } from "../contract.ts";
import gateWeb from "../web.tsx";

const pi = ids.workspace("pi");
/** A refusal's words, as a server sends them. */
const UNAVAILABLE = { namespace: "kot.gating", key: "unavailable", params: [] };
const gate = ids.thing("g1", GateKind);
/** A valid-shaped (56-char) stand-in Stellar key -- same stub the server test uses. */
const TRUSTEE_PK = "G".padEnd(56, "A");

/** The page: what its address shows, drawn by the page host (as the chrome's frame draws it). */
function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
/** Whether the stand-in refuses to provision (as a vault failure on the server would). */
let refusing = false;
beforeEach(async () => {
	refusing = false;
	// The gate's state, as the test sets it: the server would hold these in its own thingValue-backed fields.
	const trusteePk = standInValue<string>("");
	const trusteeSkToken = standInValue<string>("");
	const payTo = standInValue<string>("");
	const price = standInValue<string>("1");
	const targetPlace = standInValue(pi);
	const grantRole = standInValue("participant");
	const expirySeconds = standInValue(3600);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: gate, kind: GateKind.name, name: "Gate", ticks: ["read", "admin"] }],
			},
			// The gate's server, as the test plays it: its state, provisioning and configuring.
			serve: [
				standIn(GateKind, ({ self }) => ({
					"trustee-pk": () => trusteePk.watch(self),
					"trustee-sk-token": () => trusteeSkToken.watch(self),
					"pay-to": () => payTo.watch(self),
					price: () => price.watch(self),
					"target-place": () => targetPlace.watch(self),
					"grant-role": () => grantRole.watch(self),
					"expiry-seconds": () => expirySeconds.watch(self),
					configure: async (input) => {
						if (input.payTo !== undefined) payTo.set(input.payTo);
						if (input.price !== undefined) price.set(input.price);
						return {};
					},
					provisionTrustee: async () => {
						if (refusing) throw invalid("args", "gate: trustee unavailable", { message: UNAVAILABLE });
						if (trusteePk.value === "") {
							trusteePk.set(TRUSTEE_PK);
							trusteeSkToken.set("stand-in-token");
						}
						return { trusteePk: trusteePk.value };
					},
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "kot.gating", facet: gateWeb }],
			address: `/w/${pi}/t/${gate}?view=${GateView}`,
		},
		context,
	);
	page.render(<Page />);
});
afterEach(() => page.close(context));

it("provisions a trustee key and configures demo defaults, each live; unavailable without Admin", async () => {
	await page.screen.findByText("Trustee key: (not provisioned)");

	await page.user.click(await page.screen.findByRole("button", { name: "Provision trustee" }));
	await page.screen.findByText(`Trustee key: ${TRUSTEE_PK}`);

	await page.user.click(await page.screen.findByRole("button", { name: "Configure (demo defaults)" }));
	await page.screen.findByText("Price: 5");

	// Without Admin, trustee-pk (in the view's own read list) isn't granted -- the whole view goes unavailable.
	page.behavior.setTicks(gate, ["read"]);
	await page.screen.findByText("Not available");
	assert.deepEqual(page.errors, []);
});

it("says why provisioning was refused, on the kit's error line", async () => {
	refusing = true;
	await page.user.click(await page.screen.findByRole("button", { name: "Provision trustee" }));
	await waitFor(() => assert.ok(document.querySelector("[data-error-line]") !== null, "the refusal's line"));
	await page.screen.findByText("Trustee key: (not provisioned)"); // nothing provisioned
});
