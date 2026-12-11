# Install from source

## Supported source-build boundary

This development snapshot documents the current ARM64 laptop source-build path with Docker Engine or Docker Desktop and Docker Compose v2 (`docker compose` or standalone `docker-compose`). Portable distribution and native AMD64 qualification are deferred until the five-user laptop application is functionally accepted.

The deployment requires an existing OpenID Connect provider. Keycloak is the reference identity provider. You must supply the exact issuer, JWKS URL, audiences, and verified subject of the first platform operator. Open EPM does not accept an authored email address as a substitute for the provider's immutable subject identifier.

This is not yet a one-command production installer. Use a new, disposable deployment and database until a signed release is published.

## Prerequisites

- ARM64 Linux or Apple Silicon macOS
- Docker Engine or Docker Desktop with Docker Compose v2
- At least 8 GB of memory available to Docker for a development build
- HTTPS origins and reverse-proxy configuration for the browser and MCP endpoints
- A browser OIDC gateway with server-held tokens and an opaque session cookie for interactive sign-in; the raw web listener does not implement the login redirect itself
- A configured OIDC client with `openepm-web` and `openepm-mcp` audiences, or equivalent values reflected in your environment

## Configure

Clone the repository and create a private environment file:

```sh
git clone https://github.com/AtomicAbstraction/OpenEPM.git
cd OpenEPM
cp deploy/postgres/.env.example deploy/postgres/.env
chmod 600 deploy/postgres/.env
```

Choose an unused stable workspace ID, for example `development`, and set `EPM_PG_WORKSPACE_ID` to it. The same ID will be used when you create the workspace after platform startup. Set the initial operator issuer and immutable subject to the real account enrolled in your OIDC provider. Fill every other required value in `deploy/postgres/.env`. Generate independent random values for every database role password. Set `EPM_PG_PREVIEW_SECRET_HEX` to 64 lowercase hexadecimal characters. Never reuse examples, commit the `.env` file, or expose it in issue reports.

The public origins must be absolute HTTPS origins without a path, for example:

```text
EPM_PUBLIC_WEB_ORIGIN=https://app.example.com
EPM_PUBLIC_MCP_ORIGIN=https://mcp.example.com
```

## Build and initialize a new database

From the repository root, use a unique Compose project name so this installation cannot select an existing development database. The examples use the Compose plugin; substitute `docker-compose` if that is your installed Compose v2 command.

```sh
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml build
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml up -d db
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml --profile setup run --rm migrate
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml --profile setup run --rm bootstrap-roles
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml --profile setup run --rm bootstrap-operator
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml --profile v2 up -d
```

Inspect service state without printing the environment file:

```sh
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml ps
```

The development listeners bind to loopback ports defined in the Compose file. Place an authenticated HTTPS reverse proxy in front of them; do not expose the raw loopback services directly to the public internet.

## Create a workspace and application

1. Configure HTTPS proxy routes to the loopback platform, workspace and application MCP listeners. Keep the identity issuer, client audiences and public origins identical to your configuration. The [proxy template](deploy/proxy/openepm-base.yaml.template) and [full deployment services](deploy/release/compose.yaml) describe the route and browser-gateway boundaries. The source Compose file above is a core-service development stack, not a complete public-facing identity/proxy/sandbox installer.
2. Connect an authorized MCP client to the platform endpoint as the enrolled platform operator. Discover the current contract, then execute `platform.workspace.create` using your chosen workspace ID, display name and a stable operation key. Inspect the original platform receipt if the response is lost. The [platform contracts](docs/prd/contracts/platform.json) contain the full request and result schema.
3. Once that workspace exists, start its bound listener:

```sh
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml --profile workspace up -d workspace
```

4. Discover the workspace endpoint and verify its bound workspace ID. Execute `workspace.application.create` with `kind: "multidimensional"`, an unused application ID and a name. Use the current [workspace contract](docs/prd/contracts/workspace.json), including its authorization-model and initial-administrator conditions. An empty application contains the eight required dimensions, not sample business data.
5. Use application discovery to select the returned workspace/application, inspect its metadata, and create test members and values through authorized application operations. Do not seed business objects through SQL.

## Browser and Python rule execution

Interactive browser sign-in requires an OIDC gateway and server-side session store. The shipped full deployment definition includes those services and the proxy routes. Do not replace that boundary by putting bearer tokens into browser storage or accepting arbitrary identity headers. Configure the gateway client, issuer, callback, cookie secret and session-store credentials according to the shipped environment/template contracts before exposing the browser.

Headless Python authoring also requires the sandbox launcher, an approved builder image/profile, the matching SDK artifacts and a writable run-owned work area. See [the launcher service](deploy/release/host/openepm-sandbox-launcher.service), [launcher configuration](deploy/release/host/sandbox-launcher.env.example), [profile schema/example](deploy/release/epm_python_builder_profiles.example.json) and [Python architecture](docs/prd/10-integrations-and-extensibility.md). The core-service Compose file does not install these host dependencies. Without them, metadata/data operations may run while Python validation/build is unavailable; that is not a full application acceptance result.

The signed-release `epmctl` workflow enforces signed artifacts and host qualification. A source checkout does not supply a signed release, and signatures must not be disabled to make that workflow accept an unsigned development build. Native source qualification and production installation remain distinct.

## Verify this installation

Use separate administrator and ungranted identities in this disposable installation. Verify discovery, a bounded metadata read, an exact value write/read through the application, denial under the ungranted identity, and persistence after restarting services. If Python execution is configured, validate, privately Test, activate and run a rule and inspect its exact result and receipt. Record the source commit, image IDs, schema and relevant configuration. A healthy HTTP listener alone does not establish these outcomes.

## Stop and clean up

Stop while retaining the development database:

```sh
docker compose -p openepm-development --env-file deploy/postgres/.env -f deploy/postgres/compose.yaml --profile v2 --profile workspace down
```

Deleting volumes permanently destroys the installation's database and is intentionally not included as a routine command. Use a disposable project and an explicit, reviewed lifecycle decision if permanent removal is required.

## Current limitations

- ARM64 is the current reference source-build target. This guide exposes the required setup boundaries; it is not a one-command full-stack installer.
- The source snapshot is not a signed release and has no production support declaration.
- Clean Linux, native AMD64, sustained concurrency and physical 500-GB qualification are deferred and are not established by this source snapshot.
- Jupyter and managed notebooks are retired. Python business authoring uses the embedded editor or an authorized MCP client and the isolated headless build runtime under `deploy/python-build/`.
- The hosted `app.openepm.dev` pilot is not a shared test target for source installations.
