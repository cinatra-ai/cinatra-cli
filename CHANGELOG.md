# Changelog

All notable changes to `@cinatra-ai/cinatra` are documented here. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- **`cinatra extensions submit` prints the version, status, date and link of a
  submission** as far as the answer states them, and has `--json` for programs.
  A rejection shows no reason; it stands on the marketplace. The command exits
  with 3 when the answer states that the marketplace rejected a submission, 4
  when nothing arrived there, and 1 for a refusal that states no status.
  Through an instance, a refusal for which the instance states a status, a date
  or a link is printed with them under the instance's sentence, and one for which
  it states that the marketplace cannot be reached or that the package is too
  large is printed as "Not submitted".
  The date is the day in UTC, also for a time that states another offset; what
  is no time is left out.

- **`cinatra extensions submit` accepts the version ranges of a needed
  extension that the marketplace accepts**, such as `1.x`, `~1.2.0` or
  `>=1.2.0 <2.0.0`, and prints the notices of the marketplace's answer, one line
  each. A notice does not change the exit code.

- **Without a marketplace token in the shell, `cinatra extensions submit` with
  `--app-url` or `--profile` submits through that instance**, which uses its own
  stored marketplace login. A token in the shell takes precedence. Through an
  instance, each needed extension must be named with an exact version.

### Added

- **A development install and a preview now start with the email safety switch
  on.** The product's email safety switch (the page `/configuration/development`,
  tab Email, "Override recipient email") reads as off while no setting is
  stored, so a fresh development installation or preview whose mail transport
  was connected later delivered to the stored recipient addresses until someone
  ticked the box by hand. `cinatra install --mode dev|demo|preview` now writes
  the setting right after its setup phase: the switch on, with the recipient
  override from `--email-recipient-override <address>`, else
  `CINATRA_EMAIL_RECIPIENT_OVERRIDE`, else `nobody@example.invalid`, an address
  under the reserved `.invalid` top-level domain that no mail system delivers
  to. It prints one line that names where the address came from, never the
  address. A stored setting is kept as it is: a re-run, `instance refresh` and
  `update` write the setting only when none is stored. A malformed value is
  refused before the install changes anything, a write that cannot be made stops
  the run, and a production install refuses the flag and stores nothing for the
  setting. A development co-use install (`--on-conflict=co-use`, `--infra=share`,
  or Co-use picked from the port-conflict menu) writes the setting the same way
  from its own install tail, right after its setup, and accepts the flag.

- **`cinatra instance start` can now run several dev instances on one machine.**
  The command booted the app for the checkout you were in, and it was written
  for exactly one such checkout: the process-id file, the log and the lock all
  lived under one fixed name, so a second checkout's start refused ("does not
  match the main checkout") rather than starting anything. It also spawned the
  dev server without saying which address to bind, so an instance an operator
  wanted reachable over loopback only took the dev server's own default
  instead. `--instance <name>` is now that second instance: a plain lower-case
  name from which the runtime directory, the process-id file, the log, the
  lock, the container name and the job-queue name are all derived, so two named
  instances never share one of them. `--port <n>` and `--runtime-port <n>` name
  the instance's app port and its agent runtime's port when you give them, and
  otherwise the ports the instance's own `.env.local` already records; a named
  instance whose environment records no queue gets its own, through the
  product's own key, so two instances on one cache never drain each other's
  jobs. `--bind <address>` reaches the spawned dev server, so `--bind 127.0.0.1`
  is a loopback-only instance. A start whose name, app port or runtime port
  another RUNNING instance already holds is refused before anything is spawned
  — every running instance records what it holds next to its process-id file,
  and the refusal names that instance and the port, nothing else about it. A
  record whose process is gone is repaired rather than refused — and so is one
  whose process id a reboot has since handed to something else, because what the
  refusal asks is not merely whether that process id is alive but whether it is
  still a dev server. Starting an instance that is already healthy still reports
  it and spawns nothing. `stop` and `restart` take the same `--instance <name>`,
  so they act on the instance you mean, and `cinatra logs --instance <name>`
  reads that instance's own app log. Without `--instance` all four commands are what they
  always were, to the argument list and the environment the dev server is
  spawned with: the one instance of this checkout, on `PORT` (default 3000),
  with the dev server's own bind address.
- **Every instance on a machine can now have its own agent runtime.** An
  instance needs an agent runtime — the container that runs your installed
  agents and calls the app back for every model request — and an install told
  that the database, the cache and the connection service are somebody else's
  problem (`--infra=external`) starts none, so that instance failed at its first
  agent run. The roads that did start one either owned a whole local stack or
  belonged to the clone registry, whose ports come from a fixed range, so an
  operator running several isolated instances side by side had no way to give
  each one a runtime. `cinatra instance wayflow start --instance <name>
  --runtime-port <n> [--app-url http://127.0.0.1:<port>]` is that way: one
  runtime container for one instance, on the port you choose, in its own compose
  project and under its own container name, so a second instance starts its
  runtime beside the first and neither can address the other's. The port is
  taken as given — the fixed range belongs to the clone registry's own rows and
  is still enforced there, where a port outside it means a corrupt row. The
  address the runtime calls the app back on is yours to name, and defaults to
  what the instance's own `.env.local` already says; because your machine's
  loopback means the container itself from inside a container, the runtime is
  given that address through the container's gateway to the host, which is also
  what makes this work on an engine that runs containers without root. The
  command returns only once the runtime answers on the port it published AND the
  container can actually reach the app — the second question asked inside the
  container, since that is the only place the answer is true — and refuses,
  naming the address it could not reach, rather than leaving behind a runtime
  that looks up and fails at its first call. Re-running it against a healthy
  container writes nothing and exits 0 — "healthy" meaning it answers AND it is
  the container this command would start now, so one that was started on a
  different port or for a different app address is replaced rather than
  reported as fine. A container that is up but silent, or merely in the way, is
  replaced too. The runtime's shared secret with the app is
  read from that instance's own `.env.local` and handed to the container at
  launch — never printed, never on a command line, and never written into a file
  the command creates. `cinatra instance wayflow stop --instance <name>` takes
  that one container down and nothing else on the machine with it. Without
  `--instance` the command still manages the one shared runtime of the checkout
  you run it in, unchanged.

- **An `install --infra=external` can now create the instance's database from
  your own template.** An operator who points `cinatra install` at a PostgreSQL
  server they run themselves, and names the instance database plus the template
  it should be copied from, used to be refused: `--db-name` / `--db-template`
  selected the shared-services road and were rejected beside an explicit
  `--infra=external`, and the one place the CLI copies a database lived on that
  shared road — which needs a donor checkout on the same machine. So the
  operator whose `.env.local` was already authored had no way to let the CLI
  create the database, and had to create it by hand before every install. The
  two flags together are now that road's own database creation: `cinatra
  install --infra=external --db-name <name> --db-template <template>` creates
  `<name>` from `<template>` on the server the install points at — before setup
  and migrations run, so they find it there. It is the SAME creation both roads
  now share, so the identifier quoting, the `TEMPLATE` clause, the existence
  probe and the template checks cannot drift apart: the template must exist and
  be marked one (`ALTER DATABASE … WITH IS_TEMPLATE true ALLOW_CONNECTIONS
  false`), which is checked before anything is created, and the statement runs
  against the server's maintenance database, never the database being created.
  A database of that name that is ALREADY there is said out loud and left
  exactly as it stands — never dropped, never created over, and the template
  then not used — so the command is safe to re-run. The credential never has to
  reach a command line: with no `--db-url` the server is taken from the
  `SUPABASE_DB_URL` the checkout's `.env.local` already carries, read by key and
  used in the process, and every line the run prints names the database and the
  template only. A failure names the database and the template and carries the
  server's own words, with any embedded credential stripped. Both flags are
  needed together on this road — there is no built-in seed on a server the CLI
  does not run, so a lone `--db-name` is still refused and now says what is
  missing — and every refusal that still applies is unchanged: `--reuse-from`
  and `--bullmq-queue` are read by the shared road alone and are refused beside
  `--infra=external` rather than silently ignored, an `--on-conflict`/`--infra`
  naming a different road is still two roads, and `--db-name` must be the
  database the install itself points at. Creating a database that is not there
  adds one and touches nothing existing, so the creation itself needs no
  acknowledgement of its own — the database setup and migrations are then
  pointed at does, whichever source named it (see Changed, below).

- **`cinatra install` can now be run unattended, by a caller that has to hand
  its checkout back clean.** `install --mode dev` is the one command that makes
  an instance exist or makes it healthy, but three small things kept it out of
  reach of an operator creating many isolated instances with nobody watching —
  a CI job or an automated verification runner, working in a checkout already
  parked at an exact commit and required to hand it back byte-for-byte clean.
  The dev extension fleet was synced
  tip-tracking, so two installs of the same commit could differ; the dependency
  install was a bare `pnpm install`, which rewrites the lockfile rather than
  reporting the drift; and an existing checkout was always moved to `--ref`
  behind a `git fetch`, which is wasted work when the checkout is already at
  that commit and a network dependency where there may be none. Three opt-in
  flags close them. `--pinned-extensions` syncs the fleet at the checkout's OWN
  committed lock shas — fail-closed, so an entry that cannot be pinned stops the
  install — in the install's own sync AND in the setup phase it runs, so the
  fleet cannot float back to a tip halfway through; it is refused for a `--mode
  prod` install, which acquires its extensions pinned and integrity-verified on
  its own path; with `--mode preview` it pins the CHECKOUT's fleet, while what
  the preview image acquires stays `--fleet`'s business. `--frozen-lockfile`
  runs EVERY dependency install of the run — the install's own, and the one the
  setup phase performs when it re-links the workspace after its extension sync
  or its prod acquisition (a `--mode prod` install has three, one either side of
  the acquisition plus the child's) — as `pnpm install --frozen-lockfile`, on
  every package-manager tier, so a lockfile that no longer matches the manifests
  is a clear refusal instead of a modified tracked file. `--no-fetch` moves an
  existing checkout — a plain clone or a detached worktree — to a branch, tag or
  full commit SHA using only what that checkout already has: it requires an
  explicit `--ref`, resolves a local branch through its own `refs/heads` entry
  rather than through a same-named tag, never consults a `FETCH_HEAD` this run
  did not write, refuses and names the ref when it does not resolve locally, and
  refuses when there is no checkout to move, because cloning one is the very
  fetch it suppresses. That one fetch is all it suppresses — the run still
  clones the declared companion extension repos and installs from a registry.
  All three are off by default and nothing about a hand-run install changes.

- **An unattended install can now keep the generated extension maps clean
  too.** `--frozen-lockfile` kept the lockfile out of the caller's checkout,
  but the other file set an install writes into it — the generated extension
  maps under `src/lib/generated/` — was rewritten by the setup phase on every
  run, so a caller working in a checkout parked at an exact commit and required
  to hand it back byte-for-byte clean still got a dirty tree. With
  `--pinned-extensions` the dev extension fleet stands at the checkout's own
  committed lock, so those maps cannot legitimately move: the setup phase now
  compares them with what the generator emits for that fleet instead of
  regenerating them in place. When they match, nothing is written and the
  checkout stays clean. When they differ, the setup phase stops with its own
  exit code `22` — and the `cinatra install` it runs under fails with that same
  code, so a caller reading exit codes can tell this apart from any other
  failure — naming each file that differs and what clears it: regenerate the
  maps and commit them on the commit the checkout is parked at. Every tracked file is left exactly as it was
  handed over. Without `--pinned-extensions` the maps are regenerated in place,
  unchanged, because the fleet may genuinely have moved. Each of the two paths
  an install writes into a checkout now names the flag that avoids it, and
  `cinatra install` says so wherever it reports its own byproducts.

- **An instance on a shared PostgreSQL server can be given its own database
  name and its own template database.** Running several isolated instances on
  one machine against ONE PostgreSQL server is the cheap way to do it, and the
  database is the one thing each instance must not share. `cinatra install`
  could already create that separate database on the shared server, but it
  decided both halves itself: the name was derived from the instance, and the
  template it was copied from was always the seed the CLI maintains. An
  operator who had prepared a template database of their own — migrated and
  seeded once, so that every later instance costs a copy instead of a full
  migration run — had no way to say so, and no way to fit the CLI's databases
  into a naming scheme they already used. `--db-name <name>` now decides what
  the database is called and `--db-template <name>` what it is created from;
  with neither flag nothing changes for anyone. Both names are checked against
  one pattern — a lowercase letter, then lowercase letters, digits or
  underscores, at most 63 bytes — while the arguments are parsed, so a bad name
  costs nothing: it is refused before a checkout is touched and long before a
  connection is opened. Every name still reaches SQL quoted as an identifier.
  A legal name is not yet a safe one, so a `--db-name` is refused as well when
  it is one of the databases no cinatra command may touch, when it sits in a
  namespace the CLI creates and drops on its own (`instance clone prune` and
  `clone refresh-seed` delete those without asking), when it is the database the
  donor instance itself uses — which would put two instances in one database,
  the single thing this road exists to prevent — and when it is the template it
  would be copied from, which would run the instance inside its own template.
  The donor's own database is read from its connection string, from the path or
  from a libpq `dbname` parameter, and asked of the server when the string names
  none, so that check is made rather than skipped; in the one case where even
  that cannot answer, the run says so instead of passing over it in silence.
  A template that is marked one but still open to connections is a warning, not
  a refusal, and PostgreSQL's own `template0`/`template1` are accepted with a
  line saying the new database will be empty.
  A template named by an operator is checked for existence and for being usable
  as a template BEFORE anything is created, instead of surfacing as whatever
  the server says once the create has already been attempted. A database of the
  chosen name that already exists is used as it stands — it is never dropped
  and never created over, and a failed install rolls back only a database that
  same run created.

- **`--bullmq-queue` now names the instance's job queue.** It was accepted and
  then never read: an operator could pass it, see the install succeed, and
  believe they had separated something that was in fact still derived.
  `--bullmq-queue <name>` now really sets the instance's queue name on the
  shared Redis, which is where that isolation actually lives.

- **The preview image build can finally be tuned for a many-core builder.** The
  checkout's Dockerfile declares two build args as its documented remedy for a
  constrained or many-core host, and no CLI surface could send either one: the
  preview build assembled its `--build-arg` set from the memory ceiling and `CI`
  alone. So the remedy was unreachable from `cinatra install --mode preview` and
  from `cinatra instance preview create | refresh`, and the only ways through
  were to keep adding memory to the Docker VM, to reconfigure the whole machine
  down to fewer cores, or to bypass the CLI with a hand-run `docker build`. Two
  environment levers now reach the build. `CINATRA_PREVIEW_BUILD_CPUS` (1 .. 256)
  sets the build's page-data worker COUNT directly: `3` gives three workers, not
  two. It matters because only the UNSET default is derived, as
  `os.cpus().length - 1`, and a Docker `--cpus` or `--cpuset-cpus` cap does not
  change what that call reports. So an untuned many-core builder keeps a wide
  worker pool however narrow its CPU quota is. The count bounds what runs AFTER
  compile, so it does not fix a death DURING compile.
  `CINATRA_PREVIEW_BUILD_BUNDLER=turbopack|webpack` picks the bundler, which
  decides whether the existing memory ceiling is a lever at all: the default
  bundler dies on native memory, which `--max-old-space-size` does not bound,
  and the other dies on the V8 heap, which it does. Both follow the levers that
  came before them exactly: environment variables rather than flags, so one
  setting covers all three entrypoints; unset means unset, so an untuned preview
  still builds the resolved commit exactly as that commit's own Dockerfile
  defines; a malformed value is a hard error raised before any state is claimed;
  both are logged as part of the build's identity; and a commit whose Dockerfile
  predates the args still builds, with a warning that the values are very likely
  ignored. A failed build now names the lever that fits the death it died: on
  the default bundler path a native out-of-memory kill points at the worker count
  and the bundler, not only at the V8 old-space ceiling that cannot move it. Neither lever removes the builder-memory floor the checkout documents.

- **`cinatra instance preview stop | start`, and a refresh that stops rebuilding
  what it already has.** Every way to change a preview container used to go
  through a full `docker build`: there was no verb to stop, start or
  re-materialize one, and `refresh` rebuilt unconditionally — even when the
  image for the target SHA was already present locally. Re-pointing a preview at
  changed configuration therefore cost a full multi-stage build, although the
  only thing that needed to change was the container's environment (the durable
  volume, container name and host port are all stable across a refresh). On a
  memory-constrained host that build is not merely slow but impossible, so a
  host that could not build could not reconfigure either. Now `create` and
  `refresh` reuse an image that is already present for the target SHA
  (`--rebuild` / `--force-build` forces one), `stop` stops a preview's container
  while keeping its volume, host port, image and registry row, and `start`
  starts a stopped container in place — or re-materializes an absent one from
  the recorded image with freshly composed environment and no build at all.
  `start --recreate` does that for a running container, which is how a
  re-banded instance's stale container environment is corrected without a
  build; the container it replaces is parked and restored if the new one fails
  its health gate. `status` now reports the container's actual state (running,
  stopped or absent) alongside the registry row's, and says which verb closes
  the gap.

- **`cinatra instance wayflow start --instance <name>` now honours the callback
  address you name, and lets you name the image and the container.** The
  callback is the address the agent runtime dials the app on, and the command
  used to keep only the PORT of an `--app-url`: whatever you wrote, the
  container was handed the app through the container engine's gateway to the
  host. On an engine that runs containers without root that gateway cannot
  reach an app bound to the machine's loopback, and the usual answer — put a
  relay address on the loopback interface, forward the app port to it, and name
  that address — was refused outright, because the address had to come from a
  fixed list of names for this machine. `--app-url` is now honoured exactly as
  written, scheme, host and port: any host you name is yours to name, and the
  command proves it rather than trusting it, by probing that exact address from
  inside the container it started and refusing the start, naming the address,
  when it cannot be reached. What the container could not dial as written is
  still refused — a scheme the runtime has no client for, a missing or
  out-of-range port — and so, now, is anything besides scheme, host and port:
  a user name or a password, a path, a query or a fragment used to be dropped
  without a word, and the runtime is handed an origin it appends its own paths
  to, so they would be taken and then not used. Leaving `--app-url` out is
  unchanged: the address still comes from the instance's own `.env.local`, and
  that one names this machine's loopback, which inside a container means the
  container, so it is still dialled through the container's gateway to the
  host. `--image <tag>` runs an image you built or pulled yourself; it is never
  pulled and never built here, because what belongs under your own tag is your
  answer and not the command's guess, so an absent one is refused before
  anything is started or replaced. `--rebuild` builds this checkout's own image
  again, so a checkout you have moved forward gets an image to match, and
  replaces a running container even when that one is healthy — once the new
  image is built, so a build that fails leaves it running. Every build of that
  image now carries the checkout's commit under the standard
  `org.opencontainers.image.revision` label, which is what lets a caller read a
  running container's image and know which commit it carries. The two flags
  name two different images to run and are refused together, naming both.
  `--container <name>` names the container, validated the way the engine
  validates one; the name is written into the compose document the start
  launches from and `stop` reads it back, so a container started under a name
  you chose is the container `stop` takes down — and because such a name could
  be any container's on the machine, neither command stops or removes one under
  it that is not this instance's own runtime. Without it nothing changes, and
  the derivation is now documented: `cinatra-instance-<name>-wayflow-1` in
  compose project `cinatra-instance-<name>`.

### Changed

- **A scaffolded agent names no model.** The agent template no longer writes a
  fixed provider and model, so a new agent follows the default of the instance.
  A step that needs a certain model or capability declares it.
- **The shared Twenty CRM can start from the connector's own compose file.** A
  development install built the stack from the product checkout's compose file
  only. It now reads `cinatra/dev/services/compose.yml` of the checkout's
  `twenty-connector` when that file is there (`dev-services/compose.yml` in a
  connector pinned before the file moved), and the checkout's compose file
  when the connector has neither. The stack is the same from all of them:
  project, container names, loopback ports, volumes and logins, so an existing
  stack is reused and keeps its data. The connector's file binds each image to a digest. A connector file
  that is there but cannot be used, or that holds a part the shared stack does
  not carry (`include`, `extends`, another service, a read-only or external
  volume), stops the command with the reason; the checkout's file is then not
  used in its place. One line names the file that was used. The package `yaml`
  is a new dependency. The README lists what a connector file may use.

- **A new extension calls Cinatra's shared extension check and carries no copy of
  it.** `cinatra create-extension` used to write its own check script,
  `extension-kind-gate.mjs`, into every new repository, where it went out of date.
  Every kind now gets `.github/workflows/extension-conformance-gate.yml` instead,
  which runs the shared check on every pull request and on every push to `main`.
  The script and its tests are gone from this repository.

- **A new connector declares who may use it.** `cinatra create-extension
  connector` now writes `cinatra/config.json`, the file the shared check and the
  install both require of a connector. It starts with the default scope `admin`;
  change it to the scope your connector is meant for.

- **A new artifact extension declares its own type and carries no skill.**
  `cinatra create-extension artifact` put a matcher's `SKILL.md` into the
  package, which an instance refuses, and declared no type for the instance to
  register. The manifest now declares one type in
  `cinatra.artifact.objectTypes`. Recognizing the type by a file's content needs
  a matcher skill in a package of its own, which the scaffold does not create.

- **A new artifact with a UI exports its renderer under the key the host reads.**
  `create-extension artifact --with-ui` wrote `./renderers/detail`; the host and
  the shared check look for `./src/renderers/detail`, which it writes now.

- **`cinatra create-extension` makes an agent or an artifact in your own npm
  scope.** The scaffold used to refuse any scope but `@cinatra-ai` for these two
  kinds, although an instance installs both kinds from any vendor scope.
  `--scope <your-scope>` (or the scope prompt) now applies to every kind but a
  skill. The default scope stays `@cinatra-ai`, and a scope that is not a
  lowercase npm scope is still refused.

- **The acknowledgement an external database takes now follows the database,
  not the flag that named it.** Pointing `cinatra install --infra=external` at a
  database you run yourself has always taken an eyes-open acknowledgement —
  `--external-db-disposable` when nobody is watching, a typed confirmation on a
  terminal — because setup and migrations write to a database this install does
  not own and will never roll back, and it may be non-empty or production. That
  gate could only be reached through `--db-url`, so the one way to ARM it was to
  put a credential-bearing URL on the command line, where any process listing
  can read it — while the install that leaves the URL in its own `.env.local`,
  the road this CLI itself documents as the one where you own your own file, ran
  setup and migrations against whatever that file names with no acknowledgement
  at all. The gate now follows the database: with no `--db-url` the install
  reads the `SUPABASE_DB_URL` its checkout is really pointed at — by key, used
  in the process, never printed — and takes the same acknowledgement for it,
  before setup runs. That is the value setup itself would resolve: the
  checkout's `.env.local`, or a `SUPABASE_DB_URL` exported in your shell, which
  setup overlays over the file, so the database you acknowledge is always the
  database it writes to. `--external-db-disposable` stands on its own, so a
  target can be acknowledged without a password ever reaching a command line. Both
  roads now speak of the database by its bare NAME — the refusal, the prompt and
  the line that records the acknowledgement — instead of printing the connection
  string it was read from, and a `.env.local` that names no database has nothing
  to acknowledge: the run proceeds as before and still says for itself what it
  is missing. **This changes the behaviour of an unattended external install
  that passes no URLs:** a run whose `.env.local` names a database used to
  proceed on a bare `--yes` and is now refused, naming the flag and the
  database. Add `--external-db-disposable` to such a call.
- **`cinatra --version` now names the build it came from, so a pinned install
  can be verified from the command itself.** `package.json` carries the same
  version at the published build and at every commit of main, so a caller that
  pinned the CLI to an exact commit could not tell the two apart with `cinatra
  --version`: it had to ask its package manager which ref it had resolved, and
  a machine still running the published build answered the same string as one
  running the pin. The line is now `cinatra <version>`, followed by `(commit
  <12 hex>)` whenever the installed build can prove which commit it is, and
  `cinatra --version --json` is the machine form — the full commit and which
  source proved it, beside the package name and version. What a build can prove
  was measured rather than assumed: an install from a git ref into a directory,
  and the same spec run through `npx`, are recorded by npm as a resolved ref
  ending in the commit, in the lockfile it writes beside the installed package;
  a CLI run from a clone is named by that checkout's own HEAD; and a package
  whose manifest carries npm's `gitHead` field states its build outright. Those
  are the three the CLI reads, in that order, and each is a plain file read —
  no subprocess, no network, and no failure when none of them knows anything. A
  published build proves none of them and prints the version alone, which is
  itself the answer to "is this the published build?"; a GLOBAL install from a
  git ref records nothing either — npm writes it no lockfile, no resolved ref
  and no repository — so a pin that has to stay verifiable belongs in a
  directory install or an `npx` run. The flag is otherwise unchanged: `-v` is
  still its alias, it is still this tool's own version and never the app's, and
  it still exits 0 without printing the help banner.

- **Three install flags that did nothing now say so, or say which road they
  take.** `--redis-db` was accepted and never read. No install road applies a
  Redis database index to an instance — the shared-services road reuses the
  Redis URL it is given, unchanged — so the flag is now refused, with that
  explanation and with the one separation that does work (`--bullmq-queue`),
  instead of being accepted and quietly ignored. `--db-name`, `--db-template`,
  `--bullmq-queue` and `--reuse-from` SELECT the shared-services road: passing
  one beside an `--on-conflict` or `--infra` that names a different road used to
  take the shared-services road anyway and ignore the explicit choice, and is
  now refused while the arguments are parsed, naming both halves of the
  contradiction. A re-run that converges on an instance already recorded ready
  creates nothing, so a `--db-name` that disagrees with the database that
  instance is recorded on is refused rather than reported as done, and a
  `--db-template` or `--bullmq-queue` passed to such a re-run says plainly that
  it had no effect. The install summary now prints the database the instance is
  recorded on, never the one that was merely asked for.

### Fixed

- **A bounded command that exits just as its waiting caller is being ended
  no longer leaves its background processes running.** A command that leaves
  a live background process in its group now returns up to 250 ms later.

- **`cinatra extensions submit` accepts a needed extension that still waits for
  approval.** The command asked the package registry itself and refused every
  package whose needed extension was not published yet. The marketplace decides
  now, and its refusal names each needed extension that is neither published nor
  waiting for approval. The command sends the needed extensions as exact
  versions, which the marketplace requires; for a range it takes the highest
  published version that fits, or else one of your own that waits for approval.
  Submit the needed extensions first. `--skip-dependency-check` is not needed
  any more and is ignored.
- **A package made by `cinatra create-extension` for the `agent` and `connector`
  kinds now has what an instance asks for at install.** The agent manifest
  carries the fields the agent install requires (`packageType`,
  `manifestVersion`, `riskLevel` and the others); without them the install was
  refused. The connector's server entry is one JavaScript file, `register.mjs`;
  an instance refuses the TypeScript entry the scaffold wrote before.
  A name that starts with a digit, for example `1password`, now gives valid
  JavaScript identifiers.

- **A new agent extension no longer carries a `SKILL.md`.** `cinatra
  create-extension agent` put the agent's prompt into a skill file, and an
  instance refuses a skill file in a package that is not a skill. The prompt is
  now in the flow, in the `system` field of the model step of
  `cinatra/oas.json`.

- **`cinatra doctor` no longer requires a tool by name.** Its two tool-list
  checks passed only when the instance listed one of two blog tools. Which tools
  an instance lists depends on what is installed and changes between releases, so
  a healthy instance could be reported as failing. `local-tools-list` now passes
  when the authenticated list holds at least one tool, and `public-reachability`
  passes when the public list holds every tool of the local list (with no local
  list, at least one tool). Both lists are now read to their last page. A list
  that never ends, and a page that is answered without a tool list or holds an
  entry without a name, is a failure; one list may take 30 seconds in all, after
  which its check is skipped. `--fix` therefore no longer runs `setup dev`
  because a particular write tool is absent. The doctor no longer proves that any
  one write tool exists.

- **`cinatra instance wayflow start --instance <name>` now starts a runtime that
  can serve its instance.** Three things kept a runtime started this way from
  ever doing so. First, the container was never handed the key the runtime
  signs its context callbacks with (`CINATRA_CONTEXT_ATTEST_KEY`): the
  checkout's compose template names the bridge token and not that key, the
  command handed over the token alone, and the runtime's loader refuses to
  start without the key — so the container never answered and every start
  failed its health wait. The key now travels exactly as the token does: read
  from the instance's own `.env.local` by key, handed to the container through
  the launch environment, and never printed, never on a command line and never
  in a file the command writes. The document the start writes gains the one
  line the template lacks — the key's `${CINATRA_CONTEXT_ATTEST_KEY}`
  reference, beside the token's — and a `.env.local` without the key is refused
  by name before anything is built, replaced or started. `cinatra instance
  clone start` had the same omission; it now hands its clone's runtime the key
  from the clone's own `.env.local` and refuses by name the same way. Second,
  the check that the container can reach the app ran `node` inside an image
  that carries python only, so a runtime whose app was reachable was refused as
  one whose check could not run. The question is now asked with `node` and,
  when the image has none, with `python3` — a GET of the app's health route
  under the same 5 s bound — the answer names which of the two gave it, only an
  image with neither is reported as one the question could not be asked in, and
  every refusal still names the callback address. Third, the runtime port was
  published on every interface of the machine. It is now published on the
  machine's loopback, and `--bind <address>` names another interface — by its
  IP address, because docker publishes on addresses and refuses a name there
  (`localhost` is taken as the loopback). The document says
  `"<address>:<port>:3010"`, a value that is not an address is refused before
  anything is started, and `stop` refuses `--bind` like every other start flag.
  **This changes where a runtime started this way can be reached from:** a
  caller on another machine that dialled this machine's own address no longer
  reaches it — pass `--bind` with that interface's address, or the all-zeros
  address for every IPv4 interface.

- **`cinatra install` now mints the instance encryption key in every mode, so an
  instance can be provisioned before its first boot.** The intended unattended
  order is install, then the checkout's provisioning step, then the first boot.
  That provisioning step seals the instance's secrets with
  `CINATRA_ENCRYPTION_KEY`, and the install used to mint that key for `--mode
  prod` only — in development the app generates one on its FIRST server boot and
  writes it into `.env.local`. So a development or demo install produced a
  checkout whose provisioning step refused (`CINATRA_ENCRYPTION_KEY env var is
  required for instance-secrets encryption`) until the app had been started once,
  which is exactly the boot a single-command setup exists to make unnecessary.
  The install now authors the key itself whenever it is absent, in every mode: 32
  bytes as 64 lowercase hex characters, the same shape the app's own first boot
  writes, so a later boot finds it and generates nothing. Everything the
  production path already guaranteed for this key now holds for every mode. A
  value that is already present is carried forward byte for byte on every path —
  a fresh checkout, a `--reset-env` regeneration, and the self-heal of an
  existing file — because rotating it would orphan every secret the instance has
  already sealed, and a second install on the same checkout therefore rewrites
  nothing. A present but MALFORMED value (one that decodes to neither a 64-char
  hex nor a base64 32-byte key) now aborts the install in every mode, naming the
  variable and the file, before anything is written: a development instance has
  sealed rows as soon as it has been provisioned, so silently replacing its key
  would lose exactly as much as it would in production. No value is ever printed:
  the install names the variables it minted and nothing else.

- **`cinatra install --on-conflict=stop-existing` no longer leaks the stopped
  instance's ports, and no longer stops a stack the operator was never shown.**
  Three operator-visible changes. First, the teardown and the release of the
  stopped instance's registry row now run inside ONE held allocation lock,
  teardown first: previously the `docker compose down` ran outside the lock, so
  a concurrent install could be handed the very ports this install was about to
  claim. Second, an instance registry that cannot be parsed now ABORTS the
  command instead of being read as "there is no row to release". That silent
  read left the stopped instance holding its whole port band while the CLI
  reported the stack stopped. The registry is read BEFORE the teardown, so the
  refusal costs no containers, and a MISSING registry is still not a read
  failure: a holder proven by its Docker labels stops as before. Third, the row
  read under the lock is now compared against the stack the operator was shown
  — on the Compose project, on the Compose file set, AND on the identity the
  registry mints when it creates a row — and the command REFUSES when they
  differ instead of adopting the newer row. A slug re-provisioned at the same
  directory is a live concurrent install, and stopping it would destroy it. The
  minted identity is what makes that case detectable at all: a re-provisioning
  of a given slug picks the same Compose project and the same generated Compose
  file every time, so the two installs are identical on both of those fields
  and only the row's own identity tells them apart. That identity is a new
  `instanceNonce` field, a random value the registry mints when it CREATES a
  row and no later write rewrites; an idempotent re-run of the same install
  keeps its own. Registry files written before this release carry no such field and need
  no migration: those rows identify by their creation stamp instead, which is
  what this comparison used before the field existed, and a legacy row replaced
  by a freshly minted one is still refused. A holder recognised from its Docker
  labels rather than from a registry row carries no identity at all, so a row
  that appears for its slug during the same window is refused rather than
  adopted: it cannot be told apart from a concurrent install. With
  `--teardown-existing` the refusal also prevents a `down -v` deleting the
  named volumes of a project that was never displayed in the typed confirm.
  Re-run the command to be shown, and to confirm, the stack that is actually
  there. The refusal names the window the row drifted in accurately:
  `--teardown-existing` waits on a typed confirm, and without it there is no
  prompt at all, only the interval between the port-conflict classification and
  the allocation lock. One known gap is left open: the release of the stopped instance's band and the
  reservation of its replacement are still two transactions, so a crash between
  them leaves the default band unreserved with the old stack already gone. The
  ports are genuinely free and re-running `cinatra install` re-records the row.
  The confirm and the log line also now name the project the teardown will
  REALLY reach: an instance recorded before explicit Compose project names is
  torn down with no `-p` at all, so Compose derives the project from the
  directory name, and printing the recorded `cinatra` placeholder named a
  project the teardown never touches.

- **A concurrent `cinatra` command now waits for a teardown instead of failing
  ten seconds into it.** The allocation lock is now held across `docker compose
  down`, and Docker's own default stop grace is ten seconds per container, so
  the previous ten-second waiter deadline expired as the common case rather than
  the tail. Waiters now block up to three minutes, print a "still waiting" line
  where the command used to give up, and name the process that holds the lock. A
  lock is still only ever taken from a holder whose process is gone. The
  timed-out message also no longer advises deleting the lock file: that advice
  named the wrong command for this path, and following it while a legitimate
  teardown holds the lock removes the mutual exclusion protecting the port
  registries. An abandoned lock needs no manual cleanup.

- **An isolated install no longer starts an agent runtime that cannot boot, and
  a re-run finally repairs one that already exists.** An isolated install writes
  its own flattened compose file and brings the stack up from that file alone.
  It rendered that file with `docker compose config`, which *resolves* every
  service `env_file:` — it copies whatever the file held at that moment into
  `environment:` and drops the reference. The WayFlow runtime takes its bridge
  token from exactly such a file, `docker/wayflow/.wayflow.env`, and the
  bring-up writes that file one second *after* the render. A first install on a
  clean directory therefore froze the runtime with three static keys and no
  `CINATRA_BRIDGE_TOKEN`: the container refused to start ("FATAL:
  CINATRA_BRIDGE_TOKEN is unset or empty"), every agent run failed with
  ECONNREFUSED, and the install still exited 0, printed complete and recorded
  the instance as ready. A *second* install on the same directory worked, purely
  because the first attempt's file was on disk by then — so the failure only
  ever hit a real operator's first install. The isolated render now asks compose
  not to resolve service env files, so the generated compose *references*
  `docker/wayflow/.wayflow.env` and reads its content when the stack comes up —
  which is what the checkout's own compose file specifies for this service, and
  what keeps a rotated token propagating instead of freezing a copy of it into a
  generated file. A reconcile (`cinatra install` re-run, the recovery the
  failure message and the doctor both name) now re-renders that generated
  compose instead of skipping the work, so an instance installed by the broken
  path is repaired in place rather than carrying the defect forever. And the
  install now judges the bridge-token step by the file it was supposed to
  produce rather than by the generator's exit code: when the token cannot be
  produced, the install stops with a named, attributable failure — nothing
  built, nothing started, no instance marked ready — exactly as a broken runtime
  image build already did. A runtime that is observed restarting is reported as
  a crash loop with the command that shows why, not as a slow cold start.

  Whether Compose keeps the reference (`config --no-env-resolution`) is now
  PROBED — by rendering a throwaway compose and checking whether `env_file:`
  actually survived, not by looking for the flag in `--help` or comparing a
  version to a floor. Those are different questions, and they disagree in
  practice: Compose 2.38.2 lists the flag, accepts it, exits 0 — and inlines the
  env file anyway. A spelling check would have called that supported and frozen a
  snapshot, which is the original defect. On a Compose that does not keep the
  reference the install says so, names the version, and takes a stated fallback:
  the env file
  is provisioned before the render either way, so what compose inlines is the
  real wiring, and the generator re-symbolises those secrets to `${KEY}` values
  the isolated `up` resolves from `.env.local` — no secret is written into the
  generated file, and a rotated token still reaches the container. The
  render-time invariant now checks the *path* the wayflow service references
  (not merely that some `env_file:` is present), rejects an explicitly EMPTY
  `environment:` value that would override the file it points at, and covers
  `nango-server`, `graphiti` and `plane-mcp` on the same terms by requiring
  every `env_file:` the resolved source carried to survive into the generated
  document — and, because an inlining Compose has already stripped those
  references from the source document before that rule can look, it also checks
  all four services against the env files the checkout itself declares: the
  reference when this Compose preserves it, and otherwise every VALUE those
  files supply. Each service is named by its COMPOSE SERVICE KEY, so the
  knowledge-graph service is `graphiti`; a name the compose does not declare is
  skipped, which would disable the arm for that service in silence, and a test
  now holds every entry against the resolved compose. The empty-override
  rejection reads each service's own env file off disk, so it protects all four
  in production rather than only `wayflow`. The three siblings reach that
  coverage only when their env file EXISTS in the checkout: a CLI-driven install
  provisions `.wayflow.env` alone, so they are covered when the operator
  generated the other three from the checkout first, not on every install.
  Provisioning them from the CLI stays a follow-up.
  The generated `docker-compose.cinatra-isolated.yml` now
  states in a header comment that it is CLI-owned and re-derived in full on
  every run — it never preserved an operator edit, and a file it could not parse
  is regenerated rather than skipped, which had made corrupting the file the way
  to pin a defective compose in place. A reconcile that *fails* to regenerate
  now aborts instead of quietly bringing the old file up. The two cases where a
  generated compose genuinely *cannot* be re-derived — an ambiguous legacy band
  offset, a shifted base band — no longer warn and start the recorded file
  either: that file may be the exact tokenless compose the reconcile exists to
  repair, so it is VALIDATED against the same wiring invariant first. If it
  passes, the bring-up proceeds and says it was checked; if it fails (or cannot
  be parsed), the bring-up is REFUSED with the recovery named, rather than
  starting a runtime already known to have no bridge token.

  An install directory reached through a SYMLINK no longer fails that invariant.
  `docker compose config` emits every `env_file:` path as a realpath, while the
  paths the check compares them against are built from the directory the operator
  named — so a symlinked checkout (a linked home volume, a symlinked `TMPDIR`,
  `~/src/app` pointing elsewhere) produced two different spellings of the same
  file, and all four references read as missing. On the Compose versions that
  keep the reference — the route this release adds — that aborted the install
  outright. Both sides are now canonicalised by resolving symlinks, tolerating a
  path whose file does not exist yet (the wayflow env file is compared before a
  dry-run creates it) by canonicalising the nearest existing ancestor.

  `--no-wayflow` now opts out of that invariant's WayFlow arm, as it already
  opted out of provisioning the env file. On a Compose that inlines, the file was
  never written, so nothing carried a bridge token into the render and the check
  aborted an install that had explicitly asked for no agent runtime. The opt-out
  gates only the WayFlow arm — `nango-server`, `graphiti` and `plane-mcp` keep
  whatever protection they already have, on their own terms (each still needs
  its env file present in the checkout) — and it applies to the reconcile paths
  too, including the validation of a recorded compose that cannot be re-derived
  in place.

  The plain reconcile — a bare `cinatra install` on a checkout already recorded
  as isolated — now provisions that env file BEFORE it re-renders, as the first
  install does. On a Compose that inlines, what the render inlines *is* the
  wiring, so with the file absent the re-derived compose carried no bridge token
  and the wiring invariant refused — which dead-ended the recovery, because
  re-running the install is exactly what every one of those failures prescribes.
  And that refusal now names what an operator can do about it (provision the file
  and re-run, or install with `--no-wayflow`) instead of ending at "this is an
  internal invariant violation; please report it" — which is kept as the last
  resort rather than the only one.

  `cinatra instance wayflow start` now passes `--env-file .env.local` to the
  `up`, like every other bring-up of a recorded stack. It ups the instance's
  RECORDED compose file, and for an isolated instance rendered on a Compose that
  could not preserve `env_file:` the bridge token in that file is a
  `${CINATRA_BRIDGE_TOKEN}` placeholder only `.env.local` resolves — without the
  flag compose substituted the empty string and the runtime came back up
  tokenless, which is the crash loop this release fixes, re-introduced by the one
  command an operator runs to restart it. `stop` passes it too, so `rm` addresses
  an identically interpolated document.

  That command can now also REWRITE the recorded compose, and can REFUSE to
  start. `cinatra instance wayflow start` is the documented hand-start for an
  install that opted out of the runtime, and a `--no-wayflow` install's recorded
  compose never had a bridge-token route rendered into it at all — the render
  invariant is gated on the same opt-out that skipped provisioning the env file.
  A placeholder already IN the file can be resolved by `--env-file .env.local`;
  a directive the render never wrote cannot be. So the command now re-derives
  that generated file, with WayFlow in scope, once the env file is provisioned
  and before the `up` — the ONLY moment at which the repair reaches the
  container this run starts. It runs on `start` only, never on `stop`, and only
  when the recorded document carries no working route under either render route:
  a document that is already wired is left byte-identical and no regeneration
  runs at all. Because the re-derive can ENLARGE the instance's port map — a
  compose predating the profile-gated services gains a `wayflow` service on this
  instance's own offset host port — the command also re-points `.env.local` at
  what it allocated, through the same writer the install path uses. Without that
  the runtime would start on the offset port while the app kept dialling the
  default one: a dead port, or, with a default stack also up, ANOTHER instance's
  runtime, which is worse because it answers.

  That re-point now runs on EVERY start, not only behind a re-derive. The
  compose file, the registry row and `.env.local` are written at three different
  moments, so a run interrupted between them leaves an install whose file and row
  are already repaired while the env still names the old port; every later start
  read the repaired file, answered "already wired", and returned before it got
  to the env. What the re-point may write stays narrow. A key `.env.local`
  already carries is re-pointed from its OWN value, so credentials, database
  name, scheme and path survive. A key that already names the right port is left
  alone, so a start with nothing to repair leaves the file byte-identical. Only
  one absent key is ever written from nothing: `WAYFLOW_BASE_URL`, whose URL
  carries no credentials and whose absence IS the leak, since the app then dials
  the default `:3010`.

  The app-identity keys are narrower still. `PORT`, `BETTER_AUTH_URL` and
  `NEXT_PUBLIC_BETTER_AUTH_URL` describe the app, not the port map, so only a
  re-derive that MOVED the map can rewrite them, and only where the file already
  carries a value that disagrees with the recorded app port. `PORT` is a bare
  number, so it disagrees when it names a different number.

  The two auth keys hold URLs, and the repair claims only the ones it can
  RECOGNISE as an address of the app's own port. The isolated app is a `pnpm dev`
  server on the host, serving plain HTTP on the port this CLI allocated. So a
  self-URL is repaired only when its scheme is `http:`, its host is one of
  `localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0` or `[::]`, and the port it names
  is not 80 or 443. Every other value is left byte-identical. So
  `https://auth.example.test/custom` served by a proxy on 443,
  `http://auth.example.test:3005/x` behind a reverse proxy, and
  `http://localhost/` in front of a local nginx all come out of a start
  unchanged, whatever the app port is. No opt-out key is needed, and none is
  added.

  The test is deliberately conservative, and it declines rather than guesses. An
  `https://` origin can certainly REACH this instance, but it cannot BE the app's
  own bind, because the app terminates no TLS. No app port is ever 80 or 443
  either, since the allocator picks from 3300-3399 and `--app-port` is refused
  below 1024. The host rule is the cautious one. A LAN address or a DNS name can
  reach a server that bound every interface, so such a value MAY be the app
  rather than a proxy, and this command cannot tell which. It leaves it alone.
  The cost is that an operator who addresses the app that way repairs the port by
  hand. The alternative cost was breaking a working sign-in, which is what the
  previous rule did.

  For a URL the repair does claim, only the PORT is compared and only the PORT is
  written. One that already names the recorded port is left exactly as it is, so
  `http://127.0.0.1:3350/custom` comes out of a start untouched. One that names a
  different port keeps its credentials, host, path and query, and gains the new
  port, in the normalised spelling of the URL parser (an empty path gains its
  `/`). A value the CLI cannot parse as a URL is left alone. The infra keys below
  are unaffected by all of this and keep reading a stated-no-port URL as its
  scheme's default. The move is measured on the file this run re-derived, before
  against after. A start that merely verifies leaves all three exactly as the
  operator set them, and so does a re-derive that moved no port, however far the
  registry row lags the compose file for some other service.

  Two consequences to know before running it. First, the re-point is not limited
  to WayFlow: `SUPABASE_DB_URL`, `REDIS_URL`, the two Nango URLs, the two agent
  registry URLs and `NEO4J_URI` are re-pointed as well when the file carries them
  and their port disagrees with what this instance publishes. `.env.local` is a
  file operators maintain by hand, so the command now also PRINTS the
  `service:port` pairs it re-pointed, before the `up` — and `app:<port>` when it
  wrote the app keys, so the line can never call an app-only re-point an infra
  one. Second, the ports it speaks are the ports the generated compose it is
  about to bring up PUBLISHES, never a recorded row that lags that file. When a
  shared service's recorded port disagrees with what the file publishes, the
  command refuses the start, names the service and both ports, and changes
  nothing; it re-reads the file once more immediately before the `up`, so the
  launch is never authorised by a reading its own writes have had time to
  invalidate.

  The command also CLEARS a recorded `--no-wayflow` opt-out on the instance's
  registry row, on every path it returns from, because starting the runtime by
  hand is the act of turning it on. `cinatra instance a2a` reads that record when
  it self-heals a stale compose; left in place it would skip the bridge-token
  assertion for an instance that does run the runtime. A row that never opted out
  is not rewritten at all.
  And when the file genuinely cannot be re-derived in place (an ambiguous legacy
  band offset, a shifted base band) the recorded document is validated against
  the same wiring invariant rather than started on trust — so this command can
  now FAIL an operator's start, attributably and with the recovery named,
  instead of bringing up a runtime already known to have no bridge token.

  `cinatra instance a2a start` no longer turns the agent runtime back on for an
  install that asked for none. That command self-heals a stale isolated compose
  by re-deriving it (so the a2a-peer services it needs are present), and the
  re-derive demanded a WayFlow bridge-token route unconditionally — a route a
  `--no-wayflow` install deliberately never provisioned. On a Compose that
  inlines env files the re-derive therefore failed the wiring invariant, the
  self-heal swallowed that as a warning, and the command dead-ended on "the
  isolated compose does not include the a2a-peers services and could not be
  regenerated in place" for an instance whose compose is exactly what its own
  install wrote. An isolated install now RECORDS its WayFlow choice on the
  registry row, and the self-heal reproduces it: a lean install stays lean, and
  every instance that did not opt out — including every instance recorded before
  this field existed — keeps the route demanded exactly as before.

  Two things found while recording that command's real-run transcript, both of
  which had to be fixed for it to reach the right stack at all. `cinatra instance
  wayflow start` looks its instance up by install directory: the registry records
  whatever `--dir` was given, while the lookup uses the checkout root — which
  resolves through git and so is a realpath — so a checkout reached through a
  symlink never matched itself. And the lookup's result was the registry's
  `{slug, slot}` envelope while its caller read `composeProject` / `composeFiles`
  off a bare row, so even a row that WAS found produced undefined fields and fell
  back to the checkout basename and the base compose pair, while still reporting
  that it had read the registry. Either one meant the command built a container
  in a second, empty project rather than the instance's recorded — for an
  isolated install, generated — compose. The same install-directory
  canonicalisation is applied to the check that routes a plain re-run to its own
  isolated stack, which a symlinked checkout had likewise failed.

  **Behaviour change beyond the isolated path.** Because `bringUpInfra` is the
  single seam every local bring-up uses, judging the bridge-token step by the
  file rather than the exit code also changes the DEFAULT install: a checkout
  that cannot produce `docker/wayflow/.wayflow.env` with a non-empty
  `CINATRA_BRIDGE_TOKEN` and `CINATRA_CONTEXT_ATTEST_KEY` now ABORTS where it
  previously warned and continued. This is intended. The warn-and-continue path
  ended in exactly the failure this release fixes — a crash-looping runtime
  behind an install that exited 0 and reported ready — and it was never
  isolated-specific. `--no-wayflow` installs without the agent runtime, and the
  failure names both recoveries. That non-zero exit is proven by running the
  real `bin/cinatra.mjs` as a subprocess against a fixture checkout whose
  generator breaks, and reading its actual exit status, the rollback it logged
  and the ready marker it did not write.

- **An isolated install now states and provisions the endpoints it actually
  allocated.** Two endpoint defects shared one root cause: the per-instance port
  allocation was not threaded through to every place a port is spoken. The
  install success line hardcoded `http://localhost:3010` for the WayFlow agent
  runtime, although an isolated instance's runtime listens on the offset port
  (`3010 + offset`) — exactly what the same install had already written into
  `.env.local` as `WAYFLOW_BASE_URL`. The operator was pointed at a dead port,
  or at the *main* instance's runtime when one held the default. Separately, the
  generated isolated compose kept `CINATRA_BASE_URL:
  http://host.docker.internal:3000` on the `wayflow` service while the isolated
  app runs on its own allocated port, so everything the runtime called back into
  the app on reached the wrong app. The success line now reads the same
  `ports.wayflow[0]` that `.env.local` is written from, so the printed endpoint
  and the recorded one cannot disagree. The compose generator now substitutes
  the instance's allocated app port into every app-facing container URL that
  still names the default one. That is a substitution and not a port shift: the
  app port is drawn from its own pool (3300..3399), not from the infra band, so
  `3000 + offset` would have been wrong as well. The rewrite covers the Docker
  host gateway and the loopback spellings, leaves in-network service-DNS URLs
  and bare listen ports alone, and stands down when a compose service genuinely
  publishes the default app port, so it can never contend with the existing
  band remap. A new render invariant refuses to write a generated compose that
  still dials the default app port while the instance runs on another. The
  same repair now reaches every route that re-converges on an instance rather
  than installing one. A re-run and an explicit `--on-conflict=attach` both
  read the ports from the generated compose file they are about to bring up,
  so neither can speak from a registry row that has fallen behind it, and the
  row is corrected when it has — otherwise `cinatra instance wayflow start`,
  which reads that row, would keep naming the port the install tail just
  disproved. Relatedly, the in-place regeneration that brings an older
  instance's compose up to parity no longer decides it is current from the
  presence of the a2a dev peers alone: a file generated once those were baked
  in claimed to be current forever and so could never gain a service baked in
  later, which is how an instance ended up with a runtime it never recorded a
  port for. It now regenerates whenever the file is missing any service the
  checkout declares, and says which ones (this is an additions-only check — a
  service the checkout has since REMOVED, still present in an older recorded
  file, is not what it tests for). Two further hardenings on the same reads:
  a service the generated compose no longer publishes at all now drops out of
  the effective map instead of surviving from a stale recorded entry (it used
  to overlay the file on top of the row, so a service removed from the compose
  kept advertising its old port and could be reported started for a stack that
  does not contain it); and a SHARED service whose recorded port disagrees with
  what the file now publishes aborts the run with an error naming both ports
  and the recovery options, rather than warning and bringing the divergent
  stack up anyway on a port that may already belong to another instance's
  allocation. A short-syntax `ports` entry (`"23010:3010"`) is now read as the
  real host-port binding it is, rather than being silently skipped when
  reading a generated compose back. A generated compose file that cannot be
  PARSED at all — a hand-edit that breaks the JSON-rendered-into-YAML shape
  this CLI writes — now refuses to bring the stack up instead of falling back
  to the recorded row, which would gate on a document nobody actually read
  (precisely how a removed service and a changed static port slipped through
  before this fix). The refusal names the file, explains that Compose could
  still accept and launch it while cinatra can no longer confirm which ports
  it binds, and points at restoring or regenerating it; nothing is started and
  nothing is changed. Two more refusals on the same converge path are now
  stated rather than silent. A run that discovers, inside the allocation lock,
  that another process has moved the instance's registry row since this run
  read it (on either writer, the lagging-row repair or the in-place
  regeneration) aborts with an error naming both port maps instead of
  overwriting the other run's allocation; nothing is started, and re-running
  converges on the row as it now stands. And a shared service that has GAINED
  a port in the generated file is read as a row lagging the file and repaired
  only when the gained port lies inside the instance's own remap band
  (`offset` up to `offset + band step`); a gained port outside that band, or
  on a legacy row whose band cannot be verified, aborts before anything
  launches, because adopting it would annex a port from another instance's
  allocation.

- **A fresh install can now actually run an agent: the WayFlow runtime mounts
  the extension repos instead of starting before they exist.** The install
  brought the local stack up — the agent runtime with it — and cloned the
  declared extension repos afterwards. The runtime bind-mounts the checkout's
  `extensions/` directory and walks it once, at boot, so a first install walked
  an empty directory: it mounted **0 agents** and every
  `/agents/<vendor>/<slug>/` route answered HTTP 404. Nothing surfaced it —
  `/.health` still answered `ok`, the compose healthcheck passed, and
  `cinatra doctor` reported the runtime ready — so an install that exited 0 and
  recorded the instance ready could not run a single agent. The install now
  makes the runtime re-read the directory **after** the agent sources are on
  disk, through the loader's own hot-reload route (a restart of the one service
  when that route is unavailable), and verifies the outcome against `/.health`
  plus a real agent route rather than assuming it. The step runs only for an
  install that owns a local runtime, addresses only this host's loopback
  runtime with the bridge token, and judges availability per agent route rather
  than on the runtime's aggregate agent count.

  **Behaviour change.** An install whose runtime cannot serve its agents no
  longer exits 0. The instance is still provisioned (nothing is rolled back at
  that point), so the tail states the condition, names both recoveries, and the
  process claims the typed exit code **21** — the same
  completed-with-a-named-defect shape the local-registry skew verdict uses. A
  clean exit over a runtime that cannot run an agent is exactly the failure
  this change removes. That includes an install that put **no** agent source on
  disk at all — the declared-extension sync reporting `skipped`, or a prod
  acquisition that placed nothing: the runtime it started serves zero agents,
  which is the state `cinatra doctor` already fails on, so it is reported and
  typed rather than passed over as nothing-to-do.

  The runtime is addressed at the endpoint **this** instance publishes, which
  is read from the compose project the install brought up rather than assumed.
  An isolated or attached instance remaps the WayFlow host port, and one whose
  `.env.local` was never re-pointed still carries the default stack's `:3010` —
  so a hardcoded fallback reloaded and verified **another** instance's runtime,
  and reported this one already-mounted when that runtime happened to serve the
  same labels. The published host port now wins over any recorded value, and an
  endpoint that cannot be determined is refused (and reported) rather than
  defaulted.
- **`cinatra doctor` checks agent AVAILABILITY, not only the health endpoint.**
  The WayFlow readiness probe passed on any runtime answering `/.health` with
  `ok` or `degraded`, which is exactly what a runtime that mounted nothing
  answers. It now compares the agent sources on disk against what the runtime
  serves and probes **every** on-disk agent's own route: any 404 is a FAIL that
  names the missing routes and the recovery, any 5xx is a FAIL (mounted, not
  serving), and a route that gives no answer at all is a SKIP — an
  indeterminate probe is never reported as readiness. A route answering 405
  (the route exists, GET is not its method) is the healthy signal. Coverage
  must be proven, not assumed: a mounted count below the number of sources
  fails, and a runtime that reports no count at all is a SKIP rather than a
  pass. The probe addresses the host port this instance's own container
  publishes rather than falling back to a hardcoded `:3010` — on an isolated or
  attached instance that reported the default stack's readiness as this one's —
  and an endpoint it cannot determine is a SKIP, never a default.
- **`cinatra instance wayflow start` now names the endpoint the instance it
  started actually serves on.** The success line stated `http://localhost:3010`
  for every instance, although only the one holding the default port answers
  there. An instance installed in isolation runs its agent runtime on its own
  allocated port, so its operator was sent to a port with nothing behind it —
  and, on a machine that also runs a default instance, to a port with the WRONG
  runtime behind it, which is worse, because that one answers and every agent
  call made against it quietly drives the other instance's stack. The port is
  now read from the instance's own recorded port map, the same record the
  isolated install writes `WAYFLOW_BASE_URL` from, so the address printed here
  and the address the app dials cannot disagree. An instance that was never
  given its own ports still gets the default one.

- **A preview no longer wires itself to another instance's services, and it can
  finally reach its own connection service.** The preview composition decided
  where this instance's services live by string manipulation: it swapped a
  loopback hostname for the container's host gateway and trusted the result,
  with nothing confirming that `host.docker.internal:<port>` was *this*
  instance's service rather than a different stack's that happened to hold the
  same host port. When it was not, the preview read and wrote the other stack's
  data and reported healthy throughout, because the app reached *a* working
  service. Every container-dialed loopback endpoint is now VERIFIED before the
  composition trusts it, using the same proof the install path's port-conflict
  gate already relies on — a live container whose Compose project is rooted at
  this checkout. A mismatch is refused with the holder named (container, Compose
  project and its directory), a service that is running but publishes no host
  port is reported rather than papered over by whatever else answers on that
  port, and endpoints that are legitimately external or hosted are never
  flagged. `CINATRA_PREVIEW_ENDPOINT_OWNERSHIP=warn` prints the same finding and
  proceeds, for infrastructure that deliberately is not a Compose service of the
  checkout. Together with it, `NANGO_SERVER_URL` and `NANGO_SECRET_KEY` are now
  forwarded into the container (the address container-rewritten like its
  siblings, the credential verbatim): a preview could previously neither reach
  nor authenticate to its connection service, so saving a provider key reported
  partial success and connector flows were non-functional.

### Added

- **`cinatra install --mode preview` — a front door over the preview lifecycle.**
  Both spellings (`--mode preview` and the positional `install preview`) are
  accepted and run a documented composition: the normal dev provisioning
  (checkout at `--ref`, infra, `.env.local`), then that instance's configuration
  wired into the existing `cinatra instance preview create`, which builds a
  local non-production image at the resolved SHA and health-gates it on
  `/api/health`. Preview stays one lifecycle with one registry, one slug scheme
  and one host-port pool — `install` is a caller, not a second implementation.
  The composition supplies the four things neither side did alone: the
  passthrough environment sourced from the install rather than ambient shell
  state, a boot `CINATRA_ENCRYPTION_KEY` provisioned and persisted outside the
  checkout (so the dev `.env.local` contract gains no production-only secret),
  host-loopback Postgres/Redis endpoints rewritten to a container-reachable
  address while the app and auth URLs are re-pointed at the preview's own
  published port, and a mode translation that resolves `preview` to the
  underlying `dev` install everywhere. The checkout is left as an ordinary dev
  install — production semantics exist only inside the container — and the run
  ends with the handoff to `cinatra instance preview refresh | status | list`.
  Re-running `install --mode preview` reconciles the checkout, skips create,
  reports the existing preview's slug/SHA/port, and points ref drift at
  `refresh`; image rebuilds stay explicit.

- **Execution-plane lifecycle (`cinatra instance execution …`, exec-plane S4).**
  `install` offers an execution-mode choice — `disabled` (the default; nothing is
  provisioned and models stay fully usable), `local-dev` (run sandbox containers
  on this machine under the hardened L0 profile), or `remote` (an out-of-process
  broker you supply a URL + shared secret for) — interactive on a TTY, otherwise
  `disabled` or an explicit `--execution-mode`. Choosing a mode writes the
  execution-plane configuration for you: the env keys the instance actually reads
  plus the persisted placement mode, so a `local-dev` install boots straight into
  a successful broker↔worker handshake with **no manual env editing**. New
  `cinatra instance execution set-mode | doctor | status | pull | verify | prune |
  gc` verbs manage the mode, the digest-pinned L0 sandbox image, and the
  self-check. `cinatra doctor` gained an execution-plane section, and `cinatra
  update` / `cinatra instance refresh` keep the local image and the app moving
  together.
- **Execution self-check with five actionable checks.** `cinatra instance
  execution doctor` reports mode detection, broker reachability, the
  broker↔worker handshake (running the boot phase's own probe command over the
  L0 image and applying the boot phase's own success predicate), L0 image
  presence by digest, and egress-gateway container state — each `healthy`,
  `degraded` (with a remediation that names the actual consequence) or
  `disabled`. `--strict` exits non-zero on any degraded check.
- **L0 image lifecycle.** `execution pull` acquires the image (build for
  local-dev, digest-pinned pull for remote) and records its digest;
  `execution verify` proves the image is present, matches its recorded pin, and
  can run the handshake command under the hardened profile; `execution prune`
  reaps superseded L0 images while keeping the configured one and anything
  backing a running container.

### Changed

- **The MCP client moves from `@modelcontextprotocol/sdk@^1.29.0` to
  `@modelcontextprotocol/client@2.0.0` (exact pin).** This is a package
  migration, not a version bump: the v1 line contains zero occurrences of the
  `2026-07-28` protocol revision, so it was not a route to it at all. Both
  consumers move — `src/marketplace-mcp.mjs` (the marketplace submit path) and
  `src/login.mjs` (the OAuth primitives behind `cinatra login`).

  The marketplace path now negotiates with an explicit
  `versionNegotiation: { mode: "auto" }`: it probes for `2026-07-28` with
  `server/discover` and falls back to the 2025-era `initialize` handshake when
  the peer refuses. Measured live against the real marketplace, that peer is
  still 2025-era today (it answers the probe HTTP 400 and selects `2025-06-18`),
  so the negotiated result is unchanged — but the peer is an independently
  operated hosted service that can adopt the new revision with no change here,
  and `auto` follows it without one. The mode is passed as an options OBJECT and
  asserted to be one at module load: written as a bare string the client reads
  `mode` as `undefined` and silently selects the legacy era, producing a working
  client that never negotiated.

  `cinatra login` gains RFC 9207 authorization-response issuer validation: the
  `iss` parameter the authorization server returns on the redirect is now
  captured and validated against the discovered metadata's issuer before the
  authorization code is redeemed. This is required by the new client, not
  optional hardening — when a server advertises
  `authorization_response_iss_parameter_supported` (a Cinatra instance does), an
  absent `iss` is itself a failure. Servers that do not implement RFC 9207 are
  unaffected. Metadata discovery also now enforces the RFC 8414 issuer echo, and
  the `MCP-Protocol-Version` header it sends is pinned explicitly rather than
  inherited from the package default (the value is unchanged: `2025-11-25`).

  No CLI error surface changes shape: no command branched on an SDK error class
  or parsed an SDK message prefix, and every first-party failure message on the
  marketplace path is preserved verbatim. Two login messages deliberately change,
  both to keep attacker-controlled text off an operator's terminal: a failed
  RFC 9207 check now reports the issuer the CLI *expected* instead of the one it
  received, and an authorization-callback `error` value is shown only when it is
  a recognized OAuth error code. `bin/cinatra.mjs` prints `error.message`
  verbatim, so a value chosen by an attacker — including terminal control
  characters — would otherwise reach the console.

- **The host's extension declaration is read by SCHEMA, not by presence.** A
  Cinatra checkout may declare its extension set either as
  `cinatra.systemExtensions` — a list of versioned specs such as
  `"@cinatra-ai/nango-connector@^0.1.0"` — or as the older `cinatra.extensions`.
  `extensions acquire-prod` (which the production image build runs) and
  `extensions verify-prod` read `cinatra.systemExtensions` only when it is a
  non-empty list of well-formed versioned specs with unique names, and read
  `cinatra.extensions` otherwise. Presence alone is not enough, because a
  checkout can carry a `cinatra.systemExtensions` list of bare package names:
  reading that would discard every version range and stop enforcing that the
  locked version satisfies the declared pin. A declaration that is empty, mixed,
  malformed, unversioned or duplicated is never read as the versioned shape, and
  when no other declaration is available nothing is treated as declared — so the
  lock↔declaration bijection fails loudly instead of passing vacuously.
  Diagnostics name the declaration that was actually read.
- The CLI-managed sandbox image path is now the digest-pinned execution-plane L0
  image (built from `docker/sandbox/Dockerfile`, its resolved digest recorded).
  The retired `:latest` skill-shell image is no longer built by
  `instance reset --full` (or any other CLI path) — digest pins only.
- **The execution-plane configuration the CLI writes now matches what the
  instance actually reads.** The previous release wrote four settings no released
  Cinatra reads, so an instance configured for `local-dev` silently never started
  its sandbox. Choosing a mode now writes the real configuration — including the
  placement mode, which lives in the instance database rather than the
  environment file — and generates the instance-local secrets the plane needs.
  Existing instances configured by the previous release should re-run
  `cinatra instance execution set-mode local-dev` (or `disabled`); the old
  settings are inert and can be deleted.
- The install default is now `disabled` for every install mode. A sandbox that
  can run model-authored commands is never provisioned by omission; it is always
  an explicit choice. (Previously a dev install silently selected `local-dev`.)
- `cinatra instance sandbox build | doctor | status | gc` still work as hidden
  aliases of the new `instance execution` verbs.


### Removed

- `create-extension` no longer offers the `workflow` kind — the workflow
  extension kind is retired. The scaffolder now supports exactly four kinds
  (`agent`, `connector`, `artifact`, `skill`); requesting `workflow` is a usage
  error, and the `templates/workflow/` scaffold tree has been deleted.

### Fixed

- **A local install now provisions `NANGO_SECRET_KEY`, so Nango-backed
  connectors work on a fresh instance.** Nothing ever set it: the install mints
  `NANGO_ENCRYPTION_KEY` and `CINATRA_BRIDGE_TOKEN`, but the secret key fell
  through to whatever an operator typed at `/setup/connections` — and
  nango-server refuses anything that is not a UUID v4 with
  `invalid_secret_key_format` (HTTP 401), so every Google OAuth / Calendar /
  Gmail save failed with no hint about what the field wanted. Generating a UUID
  would not have fixed it either: `FLAG_AUTH_ENABLED=false` on the bundled
  nango-server disables its DASHBOARD auth, not its API secret-key auth, so a
  random key clears the format gate and then 401s again ("does not match any
  account") because no Nango environment carries it. The key is not ours to
  choose — nango-server seeds its own `prod`/`dev` environments into nango-db at
  first boot. So every local bring-up now ADOPTS that value: once Nango reports
  healthy, the reconcile reads the seeded environment key for this instance's
  runtime mode (`production` → `prod`, else `dev` — the same selection the CLI's
  own Nango discovery makes) and writes it into `.env.local`, where the app
  reads it. Host and container hold one value by construction. It runs on every
  local bring-up — `install`, an isolated instance, an attach, a re-converge,
  `instance refresh` and `instance reset --full` — so an instance installed
  before this fix heals on its next run: an absent key is minted, and a
  malformed one is replaced with a message naming the 401 it was causing. A
  VALID key is never rotated: one that already matches is left byte-identical
  (re-running writes nothing at all), and one that diverges is reported with the
  remedy rather than overwritten — the sole exception is `reset --full`, which
  destroyed the nango volume itself, so the key it left behind names an
  environment that no longer exists and is re-pointed at the rebuilt stack. A
  hosted `NANGO_SERVER_URL` is never touched — that key belongs to the
  operator's own Nango account — and an install pointed at one with no key set
  now says so instead of failing silently. The step is loud-but-non-fatal: an
  unreachable nango-db, a missing `psql` or a schema that moved warns (naming
  the manual read) and lets the install finish. No key value is ever logged.
  (#211)

- **`instance reset --purge-app-data` no longer strands the registry user it
  just orphaned.** The app mints one Verdaccio npm user per instance namespace
  and keeps the generated password in its own database. Purging the app data
  threw that password away but left the `htpasswd` entry behind with the old
  hash, so re-onboarding under the same name re-issued the adduser call with a
  fresh password, Verdaccio answered HTTP 401, and a supposedly fresh instance
  was blocked at `/setup/name` by its own leftovers — one more orphan per reset,
  forever. The reset now reads the namespaces the app recorded BEFORE it drops
  the schema that holds them (the live namespace, every namespace the instance
  was renamed away from, and a mint whose identity write never landed) and
  removes exactly those entries from the registry user store afterwards, then
  restarts the registry service and waits for it to serve again — Verdaccio
  merges `htpasswd` into an in-memory map and never forgets a user that left the
  file, so the rewrite alone would have left the running registry answering 401
  from the stale copy (found by running the real command against a real
  registry, not by reading the file). The boundary is deliberately narrow:
  package storage is never touched (only lines of `htpasswd` are rewritten,
  atomically, through a staging file; the sibling `.verdaccio-db.json` holds the
  package list and is left alone), registry
  users this instance never claimed are left alone (the dev-seed publisher and
  any throwaway e2e users — the reset has no evidence that those are orphans),
  `--keep-app-data` removes nothing at all because the app keeps the password
  that matches its user, and `--full` needs no reconcile because it already
  destroys the whole registry volume. Re-running the reset is a clean no-op: the
  second pass finds no user of its own and writes nothing. The step is
  loud-but-non-fatal — it runs after the destructive purge, so an unreachable
  registry, an unreadable store or a failed rewrite warns and lets the reset
  finish instead of stranding a half-built instance. Every such warning NAMES
  the users, because the row that recorded them is already purged and a re-run
  would find nothing: the warning is the operator's only remaining record. The
  namespace read itself now fails CLOSED — anything other than "the schema does
  not exist yet" aborts the reset BEFORE the drop rather than silently reporting
  that nothing was recorded — and after the restart the removal is verified
  against the live store instead of assumed. `cinatra instance reset --help` now
  documents the whole flag/purge boundary. (#208)

- **The CLI no longer needs Corepack to exist — Node 25 unbundled it.** Node 25
  removed Corepack from the distribution, and with it the `pnpm` shim Corepack
  provided, so a stock Node 25 host has NEITHER `corepack` NOR `pnpm` on `PATH`.
  Every internal workspace-install step therefore fell through to attempting a
  `corepack pnpm install` that does not exist: `cinatra instance reset` and
  `cinatra instance setup dev` reported a FAILED post-extension-sync workspace
  link and skipped extension-manifest regeneration (leaving the workspace
  unlinked), `cinatra instance clone new` failed its dependency install
  outright, and `cinatra install` was blocked at the requirements check by a
  remediation (`corepack enable`) that is impossible on that Node line.
  Dependency installs now select in three tiers — Corepack when present (the
  pin is honored by Corepack itself, unchanged), the bare `pnpm` on `PATH`
  otherwise, and finally the checkout's OWN `packageManager` pin run through
  `npm exec` (`npm exec -y -- pnpm@<pin> install`), which needs nothing but the
  npm that ships with every Node line and keeps the install as reproducible as
  the Corepack route. The clone auto-install, the post-extension-sync re-link,
  the update/reconcile dependency step and `cinatra install` all share that
  selection, and every remediation the CLI prints now names a command that is
  actually runnable on the host it printed it on. Two paths additionally fail
  CLOSED rather than mid-way: `cinatra instance reset --full` proves an install
  command exists BEFORE it tears the stack down and deletes `node_modules` (it
  previously removed the dependency tree and only then discovered it could not
  reinstall it), and `cinatra install` proves it right after the checkout
  materializes — the first moment the checkout's pin is readable — and before
  any local-ignore write, co-use hand-off, conflict resolution or infra
  bring-up. A host that has Corepack is completely unaffected. (#207)

- **`cinatra update` / `cinatra instance refresh` no longer require Corepack.**
  The update/reconcile dependency step and the post-extension-sync workspace
  re-link invoked `corepack pnpm install` unconditionally, so on a machine
  where Corepack is not enabled the update aborted at the dependency step and
  left the instance mid-reconcile — even with a perfectly good `pnpm` on
  `PATH`. Both steps now apply the same selection `cinatra install` has always
  used: pnpm runs through Corepack when Corepack is present (honoring the
  pinned pnpm) and degrades to the bare `pnpm` on `PATH` when it is not, with
  the step's progress and failure messages naming the binary actually invoked.
  When neither tool is available, the canonical `corepack pnpm install` is
  still attempted so the loud failure names the command to enable. (#205)

- **`cinatra login` can discover OAuth metadata against a real instance again.**
  Both the interactive sign-in and the token refresh passed the instance's bare
  ORIGIN as the authorization-server URL. Discovery builds its well-known URLs
  from that value and, for a URL with no path, tries only the two ROOT
  locations — which a Cinatra instance answers `404`, because its authorization
  server is mounted at `/api/auth` and the documents live at the path-suffixed
  `/.well-known/oauth-authorization-server/api/auth`. Discovery therefore
  resolved to nothing and the command aborted with `Could not discover OAuth
  metadata …` before opening a browser; an expired profile could not be
  refreshed either, and no interactive re-login was possible to repair it. The
  origin is the RESOURCE server (it is what the profile is keyed by and what the
  RFC 8707 `resource` `<origin>/api/cli` is built from); the authorization
  server is a distinct URL underneath it. Every primitive that takes an
  `authorizationServerUrl` now receives `<origin>/api/auth`, which is also the
  only value that can satisfy the RFC 8414 §3.3 issuer-echo check the instance's
  published `issuer` requires. The failure message now names every well-known
  URL that was actually tried. An authorization server that serves ONLY the root
  document is no longer discovered — no Cinatra instance is in that population.
  (#203)

- The recreate preflight no longer blocks an install over services it is not
  bringing up. It now derives each service's profile state from the profiles
  actually active for the bring-up — the same profile rules Compose applies to
  the `up` itself, including `COMPOSE_PROFILES` from the environment and from
  `--env-file` — instead of treating every service in the resolved config as
  deployed. A stateful service in a profile the install does not activate is
  reported as skipped and cannot block; the most visible symptom was a fresh
  `install --on-conflict isolated` aborting on `twenty-redis`, a service in the
  opt-in `twenty` profile that the install never starts. Services in an
  activated profile are still checked in full, so the fail-closed protection
  against recreating a stateful container across a data-format boundary is
  unchanged. (#189)
- `install --mode prod` now provisions AND validates the full hard-required
  secret set before reporting success. It mints a valid 32-byte
  `CINATRA_ENCRYPTION_KEY` (and the distinct WayFlow `CINATRA_CONTEXT_ATTEST_KEY`)
  when missing, preserves a valid existing key untouched — including across
  `--reset-env` — and aborts on a malformed encryption key rather than rotating
  it (which would orphan already-encrypted data). A new post-install gate
  validates `.env.local` against the app's required-env contract and fails the
  install naming every missing or malformed required var, instead of a silent
  success that crashes on first prod boot. (#143)
- The default (non-isolated) `install` brings up Compose with
  `--env-file .env.local`, so `${NANGO_ENCRYPTION_KEY}` (and the other minted
  secrets the base `docker-compose.yml` interpolates) reach the containers
  instead of resolving blank; a missing `.env.local` now fails the install with
  an actionable message rather than silently starting empty-secret containers.
  Restores the #108 fix that #112 dropped. (#144)
- Post-install run guidance is now mode-aware: a `--mode prod` install points at
  the supported image lifecycle (pull the pinned published release image + deploy
  via the ops Compose flow, plus `cinatra instance preview create` for local
  prod-mode verification) instead of `pnpm dev`. Dev/demo guidance is unchanged.
  (#146)
- `cinatra instance start` / `restart` refuse a production-mode checkout
  (fail-closed on the raw `.env.local` runtime mode) rather than host-booting
  `pnpm dev`, and print the same image-lifecycle guidance. (#146)
- `cinatra update --instance --ref <ref>` is rejected for a production instance —
  a git ref is not proof the corresponding published image exists; select a
  released version by image tag/digest. (#146)
- `install --dry-run` previews the isolation/port intent the real run would
  execute: `--on-conflict=isolated` with a detected conflict now shows an
  advisory app port / band offset / remapped band (matching the real isolated
  allocation flag-for-flag), a bare conflict lists the resolution choices
  instead of assuming isolation, and the preview makes no registry reservation
  and acquires no allocation lock. (#147)

## [0.1.8] - 2026-07-07

### Fixed

- `agent import` repairs the local Postgres path via the shared upsert
  helper. (#95)
- `install --on-conflict=isolated` remaps app-facing self-URLs to the
  isolated instance. (#98)
- Non-pinned dev extension sync tolerates a detached companion. (#100)
- `extensions verify-prod` resolves the agent runtime mount instead of the
  deleted install-dir knob. (#101)
- `agents install` / `agent import` / `agents uninstall` no longer crash
  against the live app schema (partial-unique agent index, text ids); the
  upsert and the uninstall lookup match the live schema shape. (#106)
- `install --on-conflict=isolated` resolves the compose config with all
  profiles, so profile-gated companion services (wayflow) move to the
  isolated port band instead of keeping the donor instance's URL. (#107)
- The default infra `up` passes `--env-file .env.local`, so
  `NANGO_ENCRYPTION_KEY` no longer resolves blank. (#108)
- `install` no longer refuses when a legacy basename project exists only in
  other, known checkouts — that refusal bricked every install into a
  directory named `cinatra` on hosts where a different checkout had run a
  legacy default stack. A legacy project rooted in the target directory, or
  with an unattributable owner, is still refused. (#109)
- `status` and `doctor` degrade gracefully when the local database is down
  or un-migrated — `status` emits a machine-readable degraded payload and
  `doctor` a FAIL assertion with remediation — instead of crashing on a bare
  connection error. (#112)
- `instance refresh` / `instance setup` apply the checkout's schema
  bootstrap before the core migration chain (matching the boot order), so
  updating an existing instance no longer aborts mid-chain on tables only
  the checkout's DDL creates; detached companion checkouts are reconciled
  to the committed lock; and a same-version local-registry seed skew on
  committed-lock pins warns without flipping the exit code. (#115)

### Added

- Layer-1 artifact-parity screen in the kind gate (`produces` implies a
  runnable materialization). (#102)

### Security

- Hardened the scaffolded extension templates: the kind gate strips
  comment/CDATA splices to a fixpoint, and every kind template's CI workflow
  declares least-privilege `permissions: contents: read`. (#114)

## [0.1.7] - 2026-07-02

### Changed

- Renamed the `dev` command to `instance` (manages named Cinatra instances).
- Replaced `setup` with `install` plus an explicit `--mode` flag.

### Removed

- Removed the legacy bare-form command aliases.
- Removed all references to the retired `create-cinatra-extension` package.

### Added

- Added `extensions verify-prod` to check a running instance against its
  required-extension lock.

## [0.1.6] - 2026-06-30

Compatibility backport. This is the version the Cinatra app pins. It carries the
prior (0.1.3) `cinatra setup dev|prod` command surface plus only the production
extension-acquisition fix, so the app can pin a fixed CLI without adopting the
0.1.4/0.1.5 command-surface migration.

### Fixed

- **Production extension acquisition no longer fails on the pnpm workspace
  symlink.** Backports the production extension-acquisition fix onto the 0.1.3 command
  surface: the acquired-tree re-verify walk (`computeTreeSha256FromDir`) now
  skips a `node_modules` install root even when pnpm lands it as a symlink — the
  in-repo `@cinatra-ai/sdk-extensions` workspace package linked into each acquired
  extension's `node_modules` — instead of failing closed on the non-regular entry.
  Branched from `v0.1.3` and ports ONLY this fix (none of the `dev`→`instance`,
  `setup`→internal-phase, or bare-form-removal refactors). Integrity is unchanged:
  a device/FIFO `node_modules`, and any symlink OUTSIDE `node_modules`, still
  hard-fail.

## [0.1.5] - 2026-06-30

The new/reorganized command surface plus the production extension-acquisition fix
at the new boundary. Published, but the Cinatra app stays on the 0.1.6 backport
for this release cycle.

### Changed

- **`cinatra create-extension` now ships the FULL self-contained kind gate into
  EVERY scaffolded extension repo (all five kinds), and defaults connectors to
  the hot-installable schema-config setup surface.** Previously only the `agent`
  and `workflow` scaffolds shipped a gate, and it was a lightweight stub ("any
  other kind → pass"). The gate (`extension-kind-gate.mjs`) is now the full,
  zero-dependency validator that mirrors the install pipeline: the common
  cross-kind rules (manifest shape, host-port names, `sdkAbiRange` grammar, the
  `@/` host-internal + non-SDK first-party import bans, the host-peer
  value-import ban over the `serverEntry` graph, the README/license contract,
  `serverEntry` preflight) PLUS the per-kind gate (agent OAS, connector manifest
  + **`configSchema`**, artifact descriptor, skill naming, workflow BPMN). The
  `connector/`, `artifact/`, and `skill/` template CI workflows now run it as a
  real `kind-gates` job instead of a no-op echo. Authors catch what the
  marketplace would reject BEFORE publishing, for every kind.
- **Scaffolded connectors now declare `cinatra.uiSurface: "schema-config"` with a
  starter `cinatra.configSchema`** (a `text` + `secret` setup form) — the
  hot-installable declarative setup surface the host renders WITHOUT a rebuild.
  This replaces the old bundled-React `setup-page.tsx` assumption as the default.
  The gate validates the `configSchema` (the extended setup-field vocabulary:
  `select`, `record-list`, `banner`, `advisory` in addition to `text`, `secret`,
  `nango-connect`, `repeatable-list`, `status-probe`, `copyable-credential`,
  `named-action`) and rejects any smuggled per-field key — the configSchema is
  pure data, never executable code or HTML. See **Migrating to hot-installable
  extensions** in `templates/_shared/MIGRATING-HOT-INSTALL.md`.

### Removed

- **BREAKING:** Removed the deprecated bare-form command aliases (`cinatra
  setup …`, `cinatra db migrate`, `cinatra clone …`, `cinatra reset dev`,
  `cinatra backup …`). These printed a one-line deprecation rename hint in 0.1.4;
  they are now gone — use the namespaced `cinatra instance …` forms. (#81, PR #82)

### Fixed

- **Production extension acquisition.** The acquired-tree re-verify walk
  (`computeTreeSha256FromDir`) now skips a `node_modules` install root even when
  pnpm lands it as a symlink, fixing a fail-closed production install.
  Integrity is unchanged: a device/FIFO
  `node_modules`, and any symlink OUTSIDE `node_modules`, still hard-fail. (#86)

## [0.1.4] - 2026-06-29

### Changed

- **Consolidated `cinatra setup` into `cinatra install --mode dev|prod`** as the
  single idempotent "make this instance exist / make it healthy" command. `install`
  is the only documented bootstrap AND reconcile entrypoint: from a clean machine it
  clones + provisions from zero (`npx cinatra install`); re-run on an existing
  checkout it skips the fresh clone and just re-runs the in-repo setup/reconcile
  phase. The standalone `setup` provisioning phase is **demoted to an internal
  phase** — it is dropped from the documented top-level command surface (no help
  row for `instance setup dev|prod` or `instance setup nango`), but it still runs
  (install invokes it, `cinatra doctor --fix` self-heals through it, and the
  `pnpm setup:dev` dev hook still works). Running `cinatra instance setup … --help`
  now steers you to `cinatra install --mode dev|prod`. The branch lifecycle stays
  separate (it manages an existing env slice, not a from-zero install) and is
  **renamed** to `cinatra instance branch setup` / `cinatra instance branch teardown`;
  the old `cinatra instance setup branch` / `cinatra instance teardown branch` forms
  (and the bare `cinatra setup branch` / `cinatra teardown branch`) still work this
  release as deprecated aliases that print a one-line stderr rename hint. (#62)
- **BREAKING:** Renamed the `cinatra dev …` command group to `cinatra instance …`.
  The Class-C local host/monorepo bootstrap commands manage a local Cinatra
  *instance* — and several take an explicit `dev|prod` mode — so the `dev` head was
  misleading (`cinatra dev setup prod` was self-contradictory). Every subcommand
  moved verbatim under the new head: the in-repo provisioning phase (folded into
  `cinatra install` by #62), `cinatra instance branch setup|teardown`,
  `cinatra instance db migrate`, the
  `cinatra instance clone …` worktree/seed commands, `cinatra instance refresh`,
  `cinatra instance tunnel`, `cinatra instance start|stop|restart`,
  `cinatra instance wordpress|drupal`, `cinatra instance reset`, and the
  `cinatra instance backup …` commands. `cinatra instance --help` lists the full
  surface. The old `cinatra dev …` namespace is **removed entirely — there is no
  back-compat alias**, so `cinatra dev …` no longer resolves (it exits with
  "Unknown command"). The unrelated bare-path aliases (`cinatra setup dev`,
  `cinatra db migrate`, `cinatra clone …`, `cinatra reset dev`, `cinatra backup …`)
  still work this release and now point their deprecation hint at the new
  `cinatra instance …` form. (#61)

### Added

- `cinatra install --on-conflict=co-use` / `--infra=share` now IMPLEMENTS the
  shared-infra co-use path (previously gated to a loud refusal). A co-use install
  runs a second instance against a donor instance's already-running services — its
  own app port and its own `cinatra_inst_<slug>` database (templated from the
  seed), but the SAME Postgres server, Redis, and Nango (no second Docker stack).
  Isolation is real where it must be: a separate database, a distinct
  `BULLMQ_QUEUE_NAME`, and a per-instance `BETTER_AUTH_COOKIE_PREFIX`. Because two
  instances on `localhost` otherwise share login cookies (the cookie domain is
  port-blind), co-use is **enabled only when the installed app isolates cookies
  per instance** — it probes the donor checkout and, if that support is absent,
  refuses with the exact app change needed and points you at
  `--on-conflict=isolated`. Sharing a donor Graphiti (org-scoped, not
  per-instance) requires the explicit `--allow-shared-graphiti`. Provisioning is
  transactional: a failure rolls back, dropping only the database this run just
  created (a name-shape + created-this-run guard). (#40)
- `cli-smoke` — an all-commands CLI smoke entry-point (`npm run cli-smoke`) that
  exercises every command in the table at the depth that is safe to run without a
  live instance (the no-side-effect surface: `--help` / `--version`, the help-only
  `instance` group head, and the read-only no-instance paths). It asserts that
  `--help` short-circuits before any handler or side-effect for every visible
  command, that every visible command id has a reachable help row (no orphaned or
  undocumented command), and that `--version` reports the package version. This is
  the single release-closeout sweep that catches "passes unit tests but breaks when
  actually run" regressions. (#58)

### Fixed

- `cinatra instance reset` now drops **every** auth table when wiping an instance.
  Previously it left some authentication tables behind, so a "reset" instance could
  retain stale auth state (orphaned accounts / sessions) instead of starting clean.
  The reset now clears the full set of auth tables for a true from-scratch state.
  (#70, PR #71)

### Known issues

The following are known limitations shipping in 0.1.4 and tracked for a follow-up
release (0.1.5):

- `cinatra instance backup` restore is not yet wired end-to-end — backups are
  created, but the restore path needs the remaining glue before it round-trips
  cleanly. (#68)
- The source-checkout production install path has a rough edge; the published
  container image is unaffected and remains the supported production install. (#74)
- `cinatra agents install` can hit a cold-boot ordering issue on a fresh machine.
  (#69)
- `cinatra instance refresh` of the dev companion apps has a known gap. (#73)

## [0.1.3] - 2026-06-25

### Changed

- Namespaced the local host/monorepo bootstrap commands under `cinatra dev …`.
  The commands you run from inside a Cinatra checkout (`setup dev|prod|nango|branch`,
  `teardown branch`, `db migrate`, the `clone …` worktree/seed commands —
  including the renamed `setup clone` → `dev clone new` — `reset dev` → `dev reset`,
  and the `backup …` commands) now live under the `cinatra dev …` group, with
  `dev refresh` / `dev tunnel` / `dev start|stop|restart` / `dev wordpress|drupal`
  keeping their existing paths. `cinatra dev --help` lists the full local-bootstrap
  surface. The top-level funnel (`install`) and the control-plane commands
  (`login`, `status`, `doctor`, `agents …`, `extensions …`, `create-extension`,
  `mcp llm-access …`, `agent export|import`) are unchanged. The old bare forms
  still work this release as DEPRECATED aliases — each prints a one-line stderr
  hint pointing at its `cinatra dev …` form (suppressed for the
  `clone slug-for-worktree` shell hook and via `CINATRA_SUPPRESS_DEPRECATION=1`).
  They will be removed in a future minor; update your scripts to the namespaced
  commands.

### Performance

- `pg` (the one heavy native runtime dependency) is now lazy-loaded behind the
  single database chokepoint instead of being imported at startup, so commands
  that never touch the database (`--help`, `--version`, `login`,
  `create-extension`, `cinatra dev --help`) no longer pay its load cost. The
  local bootstrap commands still run fully LOCALLY — `cinatra dev db migrate`
  and `cinatra dev setup` work even when the app server is down, talking to
  Postgres and local tooling directly.

### Added

- `cinatra install` now detects an existing Cinatra instance whose ports are in
  use and OFFERS + EXECUTES an isolation option instead of just aborting. On a
  terminal it prompts {Isolated / Attach / Abort} and runs your choice; you can
  also pick up front: `--on-conflict=isolated` (a second, fully separate
  instance on a remapped port band + its own app port), `--on-conflict=stop-existing`
  (stop the existing stack first, then install on the default ports),
  `--on-conflict=attach` (re-use / update the existing checkout), or
  `--infra=external` with `--db-url`/`--redis-url`/`--nango-url`/`--graphiti-url`
  (point at your own services). Naming/sizing extras: `--instance <name>`,
  `--app-port <n>`, `--port-offset auto|<n>`. Read-only views: `--list-instances`,
  `--status`. Plus `--dry-run` and `--resume`. Stopping or wiping an existing
  instance always asks for confirmation; `--yes` alone never deletes data.
  Sharing one set of services between two instances (`co-use`,
  `--infra=share`/`--on-conflict=co-use`) is gated for now: it fails loudly and
  points you at `--on-conflict=isolated`. (#17)

### Changed

- Corrected the documented minimum Node.js version to 24 (the bootstrap already
  requires it) in the README and `package.json` engines. (#17)

## [0.1.2] - 2026-06-22

### Changed

- Added `cinatra create-extension <kind>` — scaffold a new extension package on
  disk via a shared zero-dependency authoring core. Scaffold output covers all
  five kinds: agent, connector, artifact, skill, and workflow. (#7)

## [0.1.1] - 2026-06-22

### Changed

- Hardened the installer port-gate: fail-loud on a degraded conflict check, a
  `host:port` exemption, and integration tests. (#5)
- Preflight host-port conflict detection before clone and infrastructure
  bring-up. (#4)
- Set the package `author` field. (#6)

## [0.1.0] - 2026-06-22

### Added

- Initial public release of the thin, checkout-driven `cinatra` CLI, published
  as the scoped `@cinatra-ai/cinatra`. (#2)

[Unreleased]: https://github.com/cinatra-ai/cinatra-cli/compare/v0.1.6...HEAD
[0.1.8]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.8
[0.1.7]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.7
[0.1.6]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.6
[0.1.5]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.5
[0.1.4]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.4
[0.1.3]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.3
[0.1.2]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.2
[0.1.1]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.1
[0.1.0]: https://github.com/cinatra-ai/cinatra-cli/releases/tag/v0.1.0
