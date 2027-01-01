/** Compatibility hook for legacy callers. This fork does not send vendor telemetry.
 * Legacy TELEMETRY_ENABLED and TELEMETRY_URL settings have no effect. */
export const sendTelemetry = async (route: string): Promise<void> => {
  // Deliberately local: never emit usage data to an upstream service.
  void route;
};
