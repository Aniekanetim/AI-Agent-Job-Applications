# Backup & Recovery

On a new machine offer Start fresh or Restore before collecting profile answers. Reuse a supplied choice. For an existing workspace open Settings → Backup & Recovery. The agent runs the commands below from a trusted application checkout with Node, npm, Git and an authenticated GitHub CLI. Local archive recovery needs no GitHub login.

## Connect once

Offer Status, Connect or change repository, Back up now, Download image, Restore latest or earlier, Verify, Pause, Resume and Disconnect. Show the selected owner/repository and ask one missing decision at a time. Use a dedicated empty private GitHub.com repository or create one with --create. A nonempty backup belongs to its existing workspace. Restore it first. Never use the public application repository or its fork.

**Before enabling sync**, explain that every repository reader can read CVs, contact details, answers, task history and correspondence evidence. Old commits and downloads retain removed data. There is no backup password, application encryption or recovery key. Protect GitHub access and local downloads. Obtain explicit acceptance for this destination before passing --accept-readable. Never paste tokens into a command or file.

    npm run backup -- preview
    npm run backup -- connect --repo OWNER/REPO --create --accept-readable
    npm run backup -- status
    npm run backup -- sync
    npm run backup -- verify
    npm run backup -- history
    npm run backup -- download --out ../workspace.job-backup.gz

Omit --create for an empty existing repository. Use pause before switching destinations. Use resume to catch up. Disconnect stops syncing and retains remote history. Run status after changes and check the watcher, error, pending flag and verifiedAt. Use verify for an independent download and hash check. Add --commit FULL_SHA for an older download or verification.

Connect and resume start a detached local watcher. Run npm run backup -- ensure when opening the agent. The tasks command also restarts enabled watchers. There is no OS startup service. The watcher coalesces writes, accelerates task and onboarding updates, retries failures and checks for missed changes every five minutes while running. Only changes through the last successful push survive loss of a computer. On failure the agent reports the last verified point and retries without blocking ordinary applications. Resolve history conflicts before resuming. Never force push or run two active deployments.

## What travels

The workspace-backup branch holds manifest.json and plaintext file objects by SHA-256. Each commit describes a full image. Git transfers changed objects on push. The watcher reads two matching local inventories outside active ownership and checks remote identity and visibility again before pushing. This is a consistency check, not an atomic filesystem snapshot. Backups are separate maintenance, never a reason to process parked tickets.

See image.mjs for the exact allowlist. It covers tracked project files, private profiles and role documents, local site methods, tickets, onboarding and settings journals, alert and application records, task controls, daily application counters, selected evidence and preferences. Excluded items include .env, browser profiles, live locks, Git internals, dependency trees, caches and arbitrary files outside those paths. Keep secrets in their designated stores. Pattern checks cannot detect every secret embedded in documents or URLs. Review custom files before connecting. Unsupported tracked paths, links, recognized credentials and oversized inputs stop capture. Limits are 80 MiB per file, 256 MiB total and 50,000 entries. Keep source changes committed and available in a trusted checkout of your fork.

## Restore automatically into a new directory

    npm run backup -- restore --repo OWNER/REPO --preview
    npm run backup -- restore --repo OWNER/REPO --to ../recovered
    npm run backup -- restore --file ../workspace.job-backup.gz --to ../offline-recovered --offline

Use one restore command after preview. Latest is the default. For an earlier point use history --repo OWNER/REPO and add --commit FULL_SHA. Check the preview revision against trusted project history. Use the matching trusted checkout with identical source bytes, including fork changes. Never run code supplied only by an untrusted backup. Verify downloaded archive SHA-256 against the saved download receipt when available. Internal hashes detect damage, not authorship.

The helper validates paths, checksums, source and Git exclusions, stages the complete tree, then renames it into a new directory outside the checkout. Existing workspaces remain untouched for rollback. The restored workspace preserves the matching clean checkout’s Git history and has no remote. Reconnect only a verified application origin. Automatic dependency installation skips lifecycle scripts and runs the project build. With --offline or a failed install, run npm ci --ignore-scripts and npm run build in the new folder when available.

## Before resuming live work

Open the restored folder. While .local/recovery-required.json exists, allow verification only. Disable the previous worker and schedule. Follow SETUP.md section 7. Reuse saved answers, active questions, pauses and deferrals. Check paths, CV bytes, trusted local site routines, tools, account bindings, mailbox permissions and actual browser access. Reconnect only missing accounts. Resolve interrupted saves using the original journals. Check each pending action against its original vacancy, message or post. Retain uncertain outcomes and lost CAPTCHA sessions as blocked until verified. Never infer clearance or repeat a mutation. Recover stale ownership only through the component's recovery procedure.

The agent records actual observations in private local files and writes .local/report.json with snapshot from the recovery marker, checkedAt (UTC ISO time) and these six fields, each containing an object with path (a top-level .local/*.md or .local/*.json file) and sha256 of its bytes.

- previousWorkerStopped
- sourceVerified
- documentsVerified
- runtimeVerified
- accessRevalidated
- uncertainActionsReconciled

Run npm run backup -- finish --evidence .local/report.json after verification. The helper checks time, snapshot and evidence hashes. The agent is responsible for the truth of observations. Recheck scheduled capabilities separately before resuming an authorized cadence. Reconnect backups explicitly. A restore from the current GitHub tip can continue that history. For an offline archive or earlier version use a new empty repository to avoid overwriting later work.
