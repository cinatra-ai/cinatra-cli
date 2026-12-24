# {{displayName}}

{{description}} This connector advertises a capability the host can route to, registered through its `register(ctx)` server entry. Its setup page is a declarative `cinatra.configSchema` (the hot-installable schema-config UI surface), not a bundled React page, so the host renders it without rebuilding.

The server entry, `register.mjs`, is plain JavaScript: an instance refuses a package whose server entry is TypeScript. If you write the entry in TypeScript, build it to one JavaScript file before you pack; the release workflow does that for you. The files under `cinatra/migrations/` need a signature the instance trusts: without one, the install refuses a package that has them. Remove the folder and `cinatra.migrationsDir` if your connector keeps no tables.

## Works with

- The Cinatra host capability registry
- The declarative schema-config setup surface (no bundled React)

## Capabilities

- Describe the first capability this connector provides
- Describe a second capability, if any
- Replace these bullets with the real provider/tool surface
