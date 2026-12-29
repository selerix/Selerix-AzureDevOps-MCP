# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project
follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `AZURE_DEVOPS_AUTH_TYPE=interactive` - sign in with a Microsoft sign-in window instead of a PAT or the Azure
  CLI. The window opens at the first tool call, not at startup. On Windows it is the Windows account window,
  which remembers the account; elsewhere the browser opens. Needs `AZURE_DEVOPS_ENTRA_CLIENT_ID` and
  `AZURE_DEVOPS_ENTRA_TENANT_ID`. The package now includes Microsoft's Windows sign-in files (about 8 MB
  unpacked).

### Fixed

- With `AZURE_DEVOPS_AUTH_TYPE=entra`, the server now renews its token. Before, it used the token from startup
  until that expired, so every call failed with a 401 after about an hour.

## [1.7.4] - 2026-12-25

### Added

- `addWorkItemTags` and `removeWorkItemTags` - add or remove individual work item tags while keeping the
  others. They read the current tags and write the list back with a revision-guarded patch, retrying on a
  conflict. `updateWorkItem` is unchanged.

## [1.7.3] - 2026-10-15

Version 1.7.2 was not released; 1.7.3 follows 1.7.1.

### Added

- `unlinkTestRunFromWorkItems` - the undo of `linkTestRunToWorkItems` (and of the links `createBugFromTestRun`
  makes): removes work items from a test result's (or a whole run's) associated bugs and removes their links to
  those results, and the run hyperlink once none is left, from the work items (when one result is unlinked, the
  hyperlink stays while another result of the run still lists the work item). The work items themselves and
  their link to the test case are kept. Linking and unlinking the same work item to the same run are run one
  after another within the server process.
- `deleteWorkItemAttachment` - the counterpart of `addWorkItemAttachment`: removes an attachment from a work
  item, given the attachment GUID from `listWorkItemAttachments` (a file name is not accepted, because the
  same name can be attached twice). It removes the `AttachedFile` link with a revision-guarded patch and
  retries on a conflict; Azure DevOps cannot delete the uploaded file itself.

## [1.7.1] - 2026-10-15

### Added

- **Test execution tools** - trigger and manage test runs for one or many test cases:
  `startTestRun` (manual web runner, or automated via a release pipeline stage with a chosen build),
  `completeTestRun`, `listReleaseDefinitions`, `getReleaseDefinitionDetails`, `getTestResult`,
  `setTestStepResults` (mark selected or all steps Passed/Failed with a comment),
  `setTestResultOutcome` (Passed, Failed, Paused, Blocked, NotApplicable), `addTestResultComment`,
  `addTestResultAttachment` (screenshots, recordings, files; per result or per step),
  `listTestRunAttachments`, `getTestRunAttachment` (to a file, or inline when small),
  `deleteTestRunAttachment` (permanent),
  `addTestRunAttachment`, `updateTestResultAnalysis`, `listTestResolutionStates`, `assignTester`, `resetTestToActive`,
  `getTestRuns`, `getTestCaseExecutionHistory`, `getTestPoints` (current state of test points: outcome, tester,
  last run, last reset to Active, optional per-point results), `linkTestRunToWorkItems`, `createBugFromTestRun`
  and `updateBugWithTestRun`.

### Security

- **Test execution attachment tools only touch allowed folders.** `addTestResultAttachment`,
  `addTestRunAttachment` and `getTestRunAttachment` read from and write to the working directory
  and the system temp folder only. `AZURE_DEVOPS_FILE_ACCESS_DIRS` (separated like `PATH`)
  replaces that list; `*` lifts the folder limit. Credential and key files (`.env*`, SSH/cloud
  config folders, `*.pem`, `*.key`, `.npmrc`, ...) are always refused, and symbolic links are
  resolved before the check. Downloads never replace an existing file unless `overwrite: true`,
  and a download into a folder is saved as `<attachment id>-<safe name>`. Inline `base64Content`
  is limited to 1 KB, like work item attachments; use `filePath` for anything larger. The older
  `getWorkItemAttachment` and build log/artifact downloads are unchanged.

### Known issues

- **Release and test-results calls fail behind Zscaler TLS inspection.** `deleteTestRunAttachment`
  (Test Results service, `vstmr.dev.azure.com`) and the release-based tools
  (`listReleaseDefinitions`, `getReleaseDefinitionDetails`, automated `startTestRun`; Release
  service, `vsrm.dev.azure.com`) fail with `unable to get local issuer certificate` on networks
  where Zscaler re-signs those two hosts, because Node.js does not trust its root certificate.
  The delete call is implemented as the web UI makes it but has not yet succeeded through the
  tool; the release tools have not been run live. Needs a DevOps change (bypass inspection for
  those hosts, or distribute the root via `NODE_EXTRA_CA_CERTS`); see
  `docs/devops-request-ado-tls-inspection.md`. To retest live once that is done.

### Changed

- `getTestAutomationStatus` now reads the real run state and counts from Azure DevOps instead of
  returning fixed numbers.
- `runAutomatedTests` is marked deprecated in its description: it is still a placeholder that does
  not start a run. Use `startTestRun`.

## [1.6.1] - 2026-10-06

### Changed

- **Self-contained package** - `dist/index.js` is now a single esbuild bundle that includes every
  runtime dependency, so the published tarball runs with plain `node` and no `npm install`. Before,
  running it outside an installed tree failed with
  `Cannot find module '@modelcontextprotocol/sdk/server/mcp.js'`. The tarball ships only the bundle
  and `dist/THIRD_PARTY_LICENSES.txt` (license notices for every bundled package), and its
  `package.json` no longer lists runtime `dependencies`. Tools, env vars, `.env` lookup,
  and auth are unchanged.
- **Node 20 required** - `engines.node` is now `>=20.0.0`, matching what the bundled
  `@azure/identity` and `@azure/msal-node` already needed.

## [1.5.2] - 2026-10-05

### Added

- **`cancelBuild`** - cancel a queued or in-progress build by ID. Rejects builds that have already
  completed instead of silently no-oping.

## [1.5.1] - 2026-09-30

Adds a `Pipelines` tool domain covering the Build/Pipelines workflow this server had no coverage
for: scheduling builds, managing pipeline variables, and inspecting past runs, their test results,
logs, and artifacts - plus a tool that reproduces the Test Case "Associated Automation" -> Browse
flow from the Azure DevOps UI programmatically.

### Added

- **`listPipelines`**, **`getPipelineDetails`** - browse pipelines and fetch a pipeline's full
  details, including its persisted variables.
- **`updatePipelineVariables`** - add, edit, or remove variables persisted on a pipeline
  definition. Correctly avoids overwriting a secret variable's real value with the redacted empty
  string Azure DevOps returns for secrets on read, unless a caller explicitly supplies a new one.
- **`scheduleBuild`** - queue a new run with one-off, queue-time-only variable overrides (e.g.
  `TestCaseFilter`) that don't persist to the pipeline definition.
- **`listBuilds`**, **`getBuildDetails`** - list past runs for a pipeline and fetch one run's
  summary. Both follow pagination continuation tokens when no explicit `top` is given, instead of
  silently truncating to one server page.
- **`getBuildTestResults`** - a build's published pass/fail test results, including each result's
  automated test name and storage.
- **`getBuildLogs`**, **`getBuildArtifacts`** - list a build's logs/artifacts, or download one (or
  all logs, zipped) to a local file.
- **`associateAutomatedTestWithTestCase`** - associates an automated test published by a pipeline
  run with a Test Case work item by matching its `automatedTestName` and patching the test case's
  `Microsoft.VSTS.TCM.Automated*` fields, rejecting rather than guessing when a build publishes
  multiple results for the same test name across different storages.
- **`src/utils/downloadStreamToFile.ts`** - shared stream-to-temp-file-then-rename download
  helper, now used by `getBuildLogs`, `getBuildArtifacts`, and `WorkItemService.getWorkItemAttachment`
  in place of three separate copies of the same logic.

## [1.4.1] - 2026-09-22

Azure DevOps auto-HTML-encodes plain text written to a handful of fields it treats as HTML
server-side (`Microsoft.VSTS.TCM.Steps`, `System.Description`, `Microsoft.VSTS.Common.AcceptanceCriteria`,
`Microsoft.VSTS.TCM.ReproSteps`, `Microsoft.VSTS.TCM.SystemInfo`) — for an XML-wrapped field like
`Microsoft.VSTS.TCM.Steps` that produces a confusing extra layer of escaping on read-back (a
literal `>` comes back as `&amp;gt;`). Confirmed live against a real org that this is genuine Azure
DevOps server-side behavior, not something fixable in this server: `createWorkItem`/`updateWorkItem`
and their dependencies (`azure-devops-node-api`, `typed-rest-client`) pass field values through
with zero escaping of any kind.

### Added

- **`src/utils/richTextFields.ts`** — `HTML_FORMAT_WORK_ITEM_FIELDS`, `looksLikeHtml`,
  `escapeXmlText`, and `wrapPlainTextAsHtml` helpers for building the one input shape
  (already-HTML content) that survives Azure DevOps's auto-encoding untouched.
- Warnings on `createWorkItem`, `updateWorkItem`, and `bulkCreateWorkItems`'s tool descriptions and
  affected field parameters (self-contained, since remote MCP clients can't read this repo's docs),
  so MCP clients — including AI agents — see the gotcha and the fix before hitting it.
- A "Gotcha" section in `TOOL_REGISTRATION.md` with the full writeup and usage examples.

## [1.3.1] - 2026-09-16

`listWorkItemAttachments` only ever returned metadata (name/URL/size) - there was no way to read
what a screenshot referenced in a bug's Repro Steps, or a test step's evidence, actually shows.

### Added

- **`getWorkItemAttachment`** — download an attachment's actual content, given the GUID `id`
  returned by `listWorkItemAttachments`. Uses the same authenticated `azure-devops-node-api`
  connection as every other tool (PAT/NTLM/Basic/Entra, on-premises or cloud).
  - `savePath` streams content straight to disk for anything non-trivial in size. It's written
    to a collision-resistant temporary sibling first and renamed into place only once the
    download fully succeeds, so a transient network error (or a failed rename) never truncates
    an existing file or leaves a partial one behind, and two concurrent downloads to the same
    `savePath` can't clobber each other.
  - Without `savePath`, content is buffered (aborting as soon as it exceeds the limit, rather
    than after buffering the whole thing) and returned inline as `base64Content`, but rejected
    above the same 1 KB decoded limit `uploadAttachment` already enforces.

## [1.3.0] - 2026-09-16

Adds real Test Plan/Suite/Test Case management. Testing-capabilities tools like
`runAutomatedTests` or `getTestHealthDashboard` were mocked and unrelated to Azure DevOps Test
Plans; there was previously no way to read or manage Test Plan/Suite structure at all (suite
membership isn't exposed through work item links or WIQL — it lives in a separate Test
Management API).

### Added

- **`createTestPlan`**, **`getTestPlans`**, **`getTestPlanById`**, **`updateTestPlan`**,
  **`deleteTestPlan`** — full CRUD for test plans. `updateTestPlan` backfills the
  SDK-required `name`/`iteration` fields from the existing plan when a caller only wants to
  change another field, instead of sending them as `undefined`.
- **`createTestSuite`**, **`getTestSuites`**, **`getTestSuiteById`**, **`updateTestSuite`**,
  **`deleteTestSuite`** — full CRUD for test suites, including `requirementTestSuite` (requires
  `requirementId`) and `dynamicTestSuite` (requires `queryString`).
- **`addTestCasesToSuite`**, **`getTestCasesFromSuite`**, **`getSuitesForTestCase`**,
  **`removeTestCasesFromSuite`**, **`deleteTestCase`** — manage which test cases belong to a
  suite, look up which suites contain a given test case, and delete a test case work item.
- `getTestPlans`, `getTestSuites`, and `getTestCasesFromSuite` return `{ items, continuationToken }`
  instead of a bare array. Azure DevOps returns the next-page token in the
  `x-ms-continuationtoken` response header, which `azure-devops-node-api`'s generated
  `ITestPlanApi` methods discard — these three replay the same request via the API client's
  public `vsoClient`/`rest`/`createRequestOptions`/`formatResponse` members and read that header
  directly so multi-page suites/plans/test-case lists can actually be paged through.
- `startDate`/`endDate` on `createTestPlan`/`updateTestPlan` are validated as ISO date/datetime
  strings at the MCP boundary (via `z.string().date()`/`z.string().datetime({ offset: true })`,
  compatible with both Zod 3.25+ and Zod 4), rejecting locale-style or impossible calendar dates
  instead of silently becoming `Invalid Date`.

## [1.2.0] - 2026-09-15

Rounds out comment support for work items: the Discussion tab was previously write-only.

### Added

- **`getWorkItemComments`** — read the comments on a work item's Discussion tab, with `top` and
  `order` (ascending/descending by creation date) options, and pagination via `continuationToken`
  for work items with more than one page of comments.
- **`updateWorkItemComment`** — edit the text of an existing comment.
- **`deleteWorkItemComment`** — delete a comment from a work item.

All three route through the same `azure-devops-node-api` `WorkItemTrackingApi` connection every
other tool in this project uses (`getComments` / `updateComment` / `deleteComment`), which were
already available in the client but not previously wired up alongside the existing
`addWorkItemComment`.

## [1.1.1] - 2026-08-28

### Fixed

- `uploadAttachment` could crash the entire stdio server: `existsSync` only catches a missing
  `filePath` at check time, not a directory path, a permissions error, or a file removed between
  the check and the read (TOCTOU) — and `pipe()` never forwards a source stream's errors to its
  destination. Any of those now reject the call with a normal error instead of surfacing as an
  unhandled `'error'` event.
- `uploadAttachment` now rejects immediately under NTLM authentication
  (`AZURE_DEVOPS_AUTH_TYPE=ntlm`) instead of silently creating an **empty** attachment.
  `typed-rest-client`'s NTLM handler sends every request anonymously first, and on the resulting
  401 challenge re-pipes the same, already-drained file stream into the retried request.
- A failed upload no longer leaks an open file descriptor: the content stream is now destroyed in
  the `catch` path, so (on Windows in particular) the source file isn't left locked after a failed
  upload.

## [1.1.0] - 2026-08-26

First tagged release of Selerix's fork of `RyanCardin15/AzureDevOps-MCP`. Adds end-to-end
attachment support for Azure DevOps / TFS work items, along with the test infrastructure this
project didn't previously have.

### Added

- **`uploadAttachment`** — upload a file to Azure DevOps and get back its attachment URL, for
  embedding inline (e.g. `<img src="...">`) in a work item's rich-text fields or comments.
- **`addWorkItemAttachment`** — upload a file and link it to a work item as a formal attachment
  (`AttachedFile` relation), in addition to returning the URL for inline embedding.
- **`listWorkItemAttachments`** — list the attachments already linked to a work item (id, URL,
  file name, comment) by reading its relations.
- `filePath` parameter on `uploadAttachment` / `addWorkItemAttachment`, letting the server stream
  a file directly from disk instead of requiring the caller to read it, base64-encode it, and
  regenerate that entire string as a tool argument — both slow and token-expensive for anything
  but a trivial file.
- A Jest + ts-jest test suite (none existed before this release) covering all three new tools:
  success paths, validation errors, and edge cases (missing file, oversized/boundary base64,
  default vs. explicit file names).

All three tools route through this server's own authenticated `azure-devops-node-api` connection
(PAT / NTLM / Basic / Entra, cloud or on-premises) — the same connection every other tool in this
project uses — rather than requiring a separate, hand-rolled REST call.

### Changed

- `base64Content` on `uploadAttachment` / `addWorkItemAttachment` is now capped at **1 KB
  decoded** — anything larger is rejected immediately with a clear error pointing at `filePath`,
  instead of silently accepting a payload that could take many minutes to transmit.

### Fixed

- `fs.createReadStream` on a missing `filePath` doesn't throw synchronously — it emits an async
  `'error'` event that, left unhandled, crashes the process instead of failing the call cleanly.
  Now checked up front with a normal thrown error.
- The base64 decoded-size estimate now accounts for `=` padding, so a payload sitting exactly at
  the 1 KB boundary isn't incorrectly rejected.

[Unreleased]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.7.4...HEAD
[1.7.4]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.7.3...v1.7.4
[1.7.3]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.7.1...v1.7.3
[1.7.1]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.6.1...v1.7.1
[1.6.1]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.5.2...v1.6.1
[1.5.2]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.4.1...v1.5.1
[1.4.1]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.3.1...v1.4.1
[1.3.1]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/selerix/Selerix-AzureDevOps-MCP/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/selerix/Selerix-AzureDevOps-MCP/releases/tag/v1.1.0
