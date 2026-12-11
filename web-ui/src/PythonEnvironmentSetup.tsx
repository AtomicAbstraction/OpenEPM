import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./api";
import { authoringContextKey } from "./python-authoring";
import { useGovernedEffectRecovery } from "./governed-effect-recovery";
import { useStableMutationIntentKey } from "./mutation-intent";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

const register = "python.environment.register";
const profilesRead = "python.environment.profile.list";
const environmentRead = "python.environment.read";
const identifier = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
const digest = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
type Profile = {
  profileId: string;
  environmentId: string;
  imageDigest: string;
  manifestDigest: string;
  environmentVersion: number | null;
  compilerVersions: string[];
};
type Binding = {
  environment_id: string;
  state_token: string;
  status: "Active";
};
type Setup = {
  profile: Profile;
  previousStateToken?: string;
  metadata: number;
  policy: number;
  schema: number;
};
type CurrentEnvironment = {
  binding: Binding;
  imageDigest: string;
  manifestDigest: string;
  version: number | null;
};
const version = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const versionLabel = (value: number | null) =>
  value === null ? "Unversioned configuration" : `Version ${value}`;
const refusals = new Set([
  "APPLICATION_ACTION_REQUIRED",
  "APPLICATION_GRANT_REQUIRED",
  "APPLICATION_NOT_WRITABLE",
  "PYTHON_ENVIRONMENT_CONFIGURATION_UNAVAILABLE",
  "PYTHON_ENVIRONMENT_STALE_CONTEXT",
  "PYTHON_ENVIRONMENT_STATE_CONFLICT",
  "PYTHON_ENVIRONMENT_ARGUMENT_INVALID",
  "PYTHON_ENVIRONMENT_PROFILE_IDENTITY_MISMATCH",
  "OPERATION_ADMISSION_MISMATCH",
]);

/** Configuration uses the environment owner's existing registration operation.
 * A replacement carries the exact inspected token and requires its own action. */
export function PythonEnvironmentSetup({
  app,
  catalog,
  needed,
  onSelected,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  needed: boolean;
  onSelected: (binding: Binding) => void;
}) {
  const context = authoringContextKey(app, catalog);
  const [open, setOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selected, setSelected] = useState("");
  const [loaded, setLoaded] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [current, setCurrent] = useState<{
    key: string;
    environment: CurrentEnvironment | null;
  } | null>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const owner = JSON.stringify([
    app.workspaceId,
    app.applicationId,
    catalog.applicationAccess.issuer,
    catalog.applicationAccess.subjectId,
  ]);
  const available = [register, profilesRead, environmentRead].every(
    (fn) => catalog.functions[fn],
  );
  const profile =
    loaded === context
      ? profiles.find((p) => p.profileId === selected)
      : undefined;
  const selectionKey = JSON.stringify([context, profile?.profileId]);
  const inspected = current?.key === selectionKey ? current : null;
  const configured = inspected?.environment;
  const matchesProfile = Boolean(
    configured &&
      profile &&
      configured.manifestDigest === profile.manifestDigest &&
      configured.imageDigest === profile.imageDigest,
  );
  const keyFor = useStableMutationIntentKey("python-environment-setup");
  function selectedBinding(binding: Binding) {
    setOpen(false);
    startButton.current?.focus();
    onSelected(binding);
  }
  const recovery = useGovernedEffectRecovery<Setup, Binding>(
    app,
    catalog,
    context,
    {
      path: "/api/python-environment",
      tool: "execute_v2_python_program_registry",
      editor: "python-environment-setup",
      pendingLabel: "Python environment setup",
      functions: [register, profilesRead, environmentRead],
      subject: "environment setup",
      closePrompt:
        "Close this unconfirmed setup? Check the current environment before setting it up again.",
      initialRefusal: (reason) =>
        reason instanceof ApiError &&
        [400, 403, 409, 422].includes(reason.status) &&
        refusals.has(reason.code),
      result: (value, { packet, details }) => {
        if (
          !object(value) ||
          value.languageVersion !== 2 ||
          value.function !== register ||
          !object(value.result)
        )
          return null;
        const r = value.result;
        return r.operationId === packet.body.idempotencyKey &&
          r.status === "Active" &&
          r.environmentId === details.profile.environmentId &&
          r.profileId === details.profile.profileId &&
          r.imageDigest === details.profile.imageDigest &&
          r.manifestDigest === details.profile.manifestDigest &&
          digest(r.stateToken) &&
          r.metadataRevision === details.metadata &&
          r.policyRevision === details.policy + 1 &&
          r.schemaEpoch === details.schema
          ? {
              environment_id: details.profile.environmentId,
              state_token: r.stateToken,
              status: "Active",
            }
          : null;
      },
    },
    (_details, binding) => selectedBinding(binding),
  );

  async function read<T>(
    fn: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    return (
      await request<{ result: T }>(
        "/api/python-environment",
        {
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          program: { languageVersion: 2, function: fn, arguments: args },
        },
        signal,
      )
    ).result;
  }
  useEffect(() => {
    setOpen(false);
    setSelected("");
    setError("");
  }, [owner]);
  useEffect(() => {
    setLoaded("");
    setProfiles([]);
    setCurrent(null);
    if (!open || !available || recovery.pending) return;
    const next = new AbortController();
    setBusy(true);
    setError("");
    void read<{ profiles: unknown }>(profilesRead, {}, next.signal)
      .then((result) => {
        if (next.signal.aborted) return;
        if (
          !Array.isArray(result?.profiles) ||
          result.profiles.some(
            (p) =>
              !object(p) ||
              !identifier(p.profileId) ||
              !identifier(p.environmentId) ||
              typeof p.imageDigest !== "string" ||
              !/^sha256:[a-f0-9]{64}$/.test(p.imageDigest) ||
              !digest(p.manifestDigest) ||
              !(
                p.environmentVersion === null || version(p.environmentVersion)
              ) ||
              !Array.isArray(p.compilerVersions) ||
              p.compilerVersions.some((v: unknown) => typeof v !== "string"),
          ) ||
          new Set(result.profiles.map((p) => p.profileId)).size !==
            result.profiles.length
        )
          throw new Error("The server returned an invalid environment list.");
        const values = result.profiles as Profile[];
        setProfiles(values);
        setLoaded(context);
        setSelected((previous) =>
          values.some((p) => p.profileId === previous)
            ? previous
            : values.length === 1
              ? values[0].profileId
              : "",
        );
      })
      .catch((reason) => {
        if (!next.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to load environments.",
          );
      })
      .finally(() => {
        if (!next.signal.aborted) setBusy(false);
      });
    return () => next.abort();
  }, [context, open, available, recovery.pending, reload]);
  useEffect(() => {
    setCurrent(null);
    if (!open || !profile || !available || recovery.pending) return;
    const next = new AbortController();
    setBusy(true);
    setError("");
    void read<unknown>(
      environmentRead,
      { environmentId: profile.environmentId },
      next.signal,
    )
      .then((value) => {
        if (next.signal.aborted) return;
        if (!object(value) || typeof value.defined !== "boolean")
          throw new Error("The current environment could not be checked.");
        if (!value.defined && value.environment === null) {
          setCurrent({ key: selectionKey, environment: null });
          return;
        }
        const env = value.environment;
        if (
          !value.defined ||
          !object(env) ||
          env.environment_id !== profile.environmentId ||
          env.status !== "Active" ||
          !digest(env.state_token) ||
          !digest(env.manifest_digest) ||
          typeof env.image_digest !== "string" ||
          !/^sha256:[a-f0-9]{64}$/.test(env.image_digest) ||
          !object(env.manifest)
        )
          throw new Error("The current environment could not be checked.");
        setCurrent({
          key: selectionKey,
          environment: {
            binding: {
              environment_id: profile.environmentId,
              state_token: env.state_token,
              status: "Active",
            },
            imageDigest: env.image_digest,
            manifestDigest: env.manifest_digest,
            version: version(env.manifest.environmentVersion)
              ? env.manifest.environmentVersion
              : null,
          },
        });
      })
      .catch((reason) => {
        if (!next.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to check environment.",
          );
      })
      .finally(() => {
        if (!next.signal.aborted) setBusy(false);
      });
    return () => next.abort();
  }, [selectionKey, open, available, recovery.pending]);
  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  if (!available && !recovery.pending) return null;
  return (
    <div className="python-environment-setup">
      <button
        ref={startButton}
        type="button"
        disabled={recovery.busy || recovery.pending}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {needed ? "Set up environment" : "Manage environments"}
      </button>
      {(open || recovery.pending) && (
        <section aria-label="Python environment setup">
          <h4 ref={heading} tabIndex={-1}>
            Python environment
          </h4>
          {recovery.pending ? (
            <>
              <p role="status">
                {recovery.message ||
                  (recovery.busy
                    ? "Configuring environment…"
                    : "The setup result is not yet confirmed.")}
              </p>
              <button
                type="button"
                disabled={!recovery.retryReady || recovery.busy}
                onClick={() => void recovery.retry()}
              >
                Check setup result
              </button>
              {recovery.canCloseRecovery && (
                <button
                  type="button"
                  disabled={recovery.busy}
                  onClick={() => {
                    if (recovery.closeRecovery()) {
                      setOpen(true);
                      setReload((n) => n + 1);
                    }
                  }}
                >
                  Check current environment
                </button>
              )}
            </>
          ) : (
            <>
              <p>
                Choose a build environment for this application. Your source
                draft stays open.
              </p>
              {busy && <p role="status">Loading environment choices…</p>}
              {error && <p role="alert">{error}</p>}
              {recovery.message && <p role="status">{recovery.message}</p>}
              {loaded === context && profiles.length === 0 && (
                <p>
                  No build profiles are available on this server. A server
                  administrator needs to configure one.
                </p>
              )}
              {loaded === context && profiles.length > 0 && (
                <>
                  <label>
                    Available configuration
                    <select
                      aria-label="Environment server profile"
                      value={selected}
                      disabled={busy}
                      onChange={(event) => setSelected(event.target.value)}
                    >
                      <option value="">Choose a profile</option>
                      {profiles.map((p) => (
                        <option key={p.profileId} value={p.profileId}>
                          {p.environmentId} ·{" "}
                          {p.environmentVersion === null
                            ? p.profileId
                            : versionLabel(p.environmentVersion)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {profile && (
                    <p>
                      Environment: <strong>{profile.environmentId}</strong>
                    </p>
                  )}
                  {profile && inspected && (
                    <dl className="python-environment-comparison">
                      <div>
                        <dt>Currently configured</dt>
                        <dd>
                          {configured
                            ? versionLabel(configured.version)
                            : "Not configured"}
                        </dd>
                      </div>
                      <div>
                        <dt>Selected configuration</dt>
                        <dd>{versionLabel(profile.environmentVersion)}</dd>
                      </div>
                    </dl>
                  )}
                  {configured &&
                    (matchesProfile ? (
                      <p>This configuration is already in use.</p>
                    ) : (
                      <p>
                        The selected configuration differs from the current one.
                        Changing it affects this application. Existing sources
                        must be saved and validated against the new
                        configuration before reuse.
                      </p>
                    ))}
                  <button
                    type="button"
                    disabled={busy || recovery.busy || !profile || !inspected}
                    onClick={() => {
                      if (!profile || !inspected || recovery.busy) return;
                      if (configured && matchesProfile) {
                        selectedBinding(configured.binding);
                        return;
                      }
                      const schema = catalog.revisions.schemaEpoch;
                      if (
                        typeof schema !== "number" ||
                        !Number.isSafeInteger(schema) ||
                        schema < 0
                      )
                        return;
                      const details = {
                        profile,
                        metadata: catalog.revisions.metadata,
                        policy: catalog.revisions.policy,
                        schema,
                        ...(configured
                          ? {
                              previousStateToken:
                                configured.binding.state_token,
                            }
                          : {}),
                      };
                      void recovery.submit(
                        {
                          workspaceId: app.workspaceId,
                          applicationId: app.applicationId,
                          confirmed: true,
                          idempotencyKey: keyFor([
                            owner,
                            context,
                            profile.profileId,
                            profile.manifestDigest,
                            details.previousStateToken,
                          ]),
                          program: {
                            languageVersion: 2,
                            function: register,
                            arguments: {
                              environmentId: profile.environmentId,
                              profileId: profile.profileId,
                              expectedMetadataRevision: details.metadata,
                              expectedPolicyRevision: details.policy,
                              expectedSchemaEpoch: details.schema,
                              ...(details.previousStateToken
                                ? {
                                    expectedStateToken:
                                      details.previousStateToken,
                                  }
                                : {}),
                            },
                          },
                        },
                        details,
                      );
                    }}
                  >
                    {configured
                      ? matchesProfile
                        ? "Use existing environment"
                        : "Change environment"
                      : "Configure environment"}
                  </button>
                  {configured && !matchesProfile && (
                    <button
                      type="button"
                      disabled={busy || recovery.busy}
                      onClick={() => selectedBinding(configured.binding)}
                    >
                      Keep current environment
                    </button>
                  )}
                </>
              )}
              {(error || recovery.message) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setReload((n) => n + 1)}
                >
                  Reload environment choices
                </button>
              )}
              <button
                type="button"
                disabled={recovery.busy}
                onClick={() => {
                  setOpen(false);
                  startButton.current?.focus();
                }}
              >
                Cancel setup
              </button>
            </>
          )}
        </section>
      )}
    </div>
  );
}
