import type { SemanticArtifactManifest } from "@cinatra-ai/sdk-extensions";

// {{packageName}} models a specific kind of content as an artifact type of its own.
//
// The `cinatra.artifact` block in package.json is the host-read manifest; this
// typed export mirrors its `accepts` so the shape is checked against the SDK
// contract. The type itself, `{{packageName}}:{{base}}`, is declared only
// there, in `objectTypes`: the host registers exactly the types it finds in it.
// `@cinatra-ai/sdk-extensions` is an OPTIONAL peer — the host workspace provides
// it; it is never installed from a registry by this template.
//
// This stub accepts text/markdown files. Extend `accepts` (file / connectorRef /
// dashboard) and the type's `schema` as your artifact type needs. To let the
// host recognize the type by a file's content, publish a matcher skill as a
// package of its own, declare it in `cinatra.dependencies` and name it in
// `skills.matchers`; this package itself must not hold a skill.
export const {{camelBase}}ArtifactManifest: SemanticArtifactManifest = {
  accepts: {
    file: {
      mimeTypes: ["text/markdown"],
    },
  },
};
