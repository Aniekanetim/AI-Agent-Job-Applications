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

Connect and resume start a detached local watcher. Run npm run backup -- ensure when opening the agent. The tasks command also restarts enabled watchers. On Windows run ./automation/backup/startup.ps1 install in PowerShell to resume enabled backups at user sign-in. Use status or remove to inspect or remove this installation’s shortcut. No system service is required. The watcher coalesces writes, accelerates task and onboarding updates, retries failures and checks for missed changes every five minutes while running. Only changes through the last successful push survive loss of a computer. On failure the agent reports the last verified point and retries without blocking ordinary applications. Resolve history conflicts before resuming. Never force push or run two active deployments.

## Standalone recovery from a trusted private mirror

Use Git, Node and npm on the new computer. Authenticate with GitHub to retrieve the private backup. Confirm the private repository owner and commit from the backup receipt or the trusted GitHub account. Only execute a trusted backup. A checksum alone cannot authenticate code on a compromised repository. Do not run the application in the mirror itself.

    gh repo clone OWNER/REPO backup-copy -- --branch workspace-backup --single-branch --depth 1
    cd backup-copy
    git rev-parse HEAD
    npm run backup -- recover --commit VERIFIED_FULL_SHA --preview
    npm run backup -- recover --commit VERIFIED_FULL_SHA --to ../recovered

The tool reads exact Git object bytes including binary files, verifies the complete tree against manifest.json and stages a new workspace outside the mirror. It creates an isolated Git repository tracking source only, with no remote. Other files are ignored by default. Keep the private clone secure. Open the recovered folder for verification. The original installation, public source checkout and backup password are unnecessary. For an older v2 version, fetch and check out the trusted commit in a separate clone first.

Recovery rebuilds dependencies from the lockfile without lifecycle scripts, then runs the project build. Internet access or a populated npm cache is required for installation. With --offline, or after a failed rebuild, run npm ci --ignore-scripts and npm run build later. Restore local tools, secrets and host integrations separately.

## What travels

The first successful sync after upgrade appends a v2 snapshot to the existing history. It mirrors the workspace under original names, including untracked files, private candidate data, site methods, build output, settings, evidence and journals. Backup settings contain the destination, ID and enabled preference. The new device starts paused with its own verification and sync metadata. The recovery guard in the mirror prevents accidental live work. Previous v1 snapshots retain their historical format and require the matching trusted source for restore.

Keep the workspace dedicated to the application. New files sync by default even if ignored by Git. Review image.mjs excluded() for exceptions including .env, authentication stores, browser data, locks, caches, dependency directories, test worktrees, Git metadata and workflow automation. Recognized credentials, unsupported links or oversized files stop capture. Pattern checks cannot detect all secrets in arbitrary files. Limits are 80 MiB per file, 256 MiB per image and 50,000 entries. The watcher performs two matching reads around ownership checks. This cannot guarantee an atomic disk snapshot. Never share or publish the mirror.

## Other recovery sources

    npm run backup -- restore --repo OWNER/REPO --commit VERIFIED_FULL_SHA --to ../recovered
    npm run backup -- restore --file ../workspace.job-backup.gz --sha256 TRUSTED_DOWNLOAD_DIGEST --to ../recovered --offline

These alternatives run from the backup tool. Pin the trusted commit or archive checksum for independent v2 installation. Without a pin, restore requires matching trusted source. Only recover to an unused directory. Existing workspaces remain untouched.

## Before resuming live work

Open the restored folder. While .local/recovery-required.json exists, allow verification only. Disable the previous worker and schedule. Follow SETUP.md section 7. Reuse saved answers, active questions, pauses and deferrals. Check paths, CV bytes, trusted local site routines, tools, account bindings, mailbox permissions and actual browser access. Reconnect only missing accounts. Resolve interrupted saves using the original journals. Check each pending action against its original vacancy, message or post. Retain uncertain outcomes and lost CAPTCHA sessions as blocked until verified. Never infer clearance or repeat a mutation. Recover stale ownership only through the component's recovery procedure.

The agent records actual observations in private local files and writes .local/report.json with snapshot from the recovery marker, checkedAt (UTC ISO time) and these six fields, each containing an object with path (a top-level .local/*.md or .local/*.json file) and sha256 of its bytes.

- previousWorkerStopped
- sourceVerified
- documentsVerified
- runtimeVerified
- accessRevalidated
- uncertainActionsReconciled

Run npm run backup -- finish --evidence .local/report.json after verification. The helper checks time, snapshot and evidence hashes. The agent is responsible for the truth of observations. Recheck scheduled capabilities separately before resuming an authorized cadence. After verifying the old device has stopped and the repository identity still matches, use npm run backup -- resume for the recovered current tip. Reinstall the login shortcut if applicable. A restore from the current GitHub tip can continue that history. For an offline archive or earlier version use a new empty repository to avoid overwriting later work.
