// {{packageName}}: the connector's server entry.
//
// The host imports this file (`cinatra.serverEntry` in package.json) and calls
// `register(ctx)`. It is JavaScript because an instance imports it as it is in
// the package; an instance refuses a TypeScript entry. Reach the host only
// through `ctx`: a value import of a host package is refused too. The type in
// the comment below is erased, so it is allowed.

export const {{pascalBase}}ConnectorId = "{{slug}}";

/** Your provider: shape it to the contract of the capability you serve. */
export const {{camelBase}}Provider = {
  id: {{pascalBase}}ConnectorId,
};

/** @param {import("@cinatra-ai/sdk-extensions").ExtensionHostContext} ctx */
export function register(ctx) {
  // Replace "example-capability" with the id of the capability you serve.
  // A host port you use here must stand in `cinatra.requestedHostPorts`.
  ctx.capabilities.registerProvider("example-capability", {
    packageName: "{{packageName}}",
    impl: {{camelBase}}Provider,
  });
}
