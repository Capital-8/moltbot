import { isOpenClawIdTunnelPrincipalCurrent } from "./openclaw-id/tunnel-principal.js";
import { resolveAuthenticatedPersonalGatewayProfileId } from "./server-methods/gateway-personal-caller.js";
import type { GatewayClient } from "./server-methods/types.js";

/** The person using a listed OpenClaw ID v2 device, or receiving a notification on one. */
export function listedDevicePersonProfileId(client: GatewayClient | null): string | undefined {
  const principal = client?.internal?.openclawIdPrincipal;
  const authority = principal?.authority;
  if (
    !principal ||
    principal.kind === "node" ||
    !authority ||
    !("v" in authority) ||
    !isOpenClawIdTunnelPrincipalCurrent(principal)
  ) {
    return undefined;
  }
  return client.internal?.verifiedPushRecipient
    ? client.authenticatedUserProfile?.profileId
    : resolveAuthenticatedPersonalGatewayProfileId(client);
}

/** The device that asked can be removed while its work goes on, so the person's others can answer. */
export function isRequesterOnListedDevice(
  requestedByProfileId: string | null | undefined,
  client: GatewayClient | null,
): boolean {
  return Boolean(
    requestedByProfileId && listedDevicePersonProfileId(client) === requestedByProfileId,
  );
}
