## Aegis review: T-2026-11-28-005, neurons vault containment (a-neurons-vault @ 7e05414, 0.1.1)

**Verdict: approve with fixes.** `Vault.abs` and `writable` are sound, and I found no tool argument that builds a path into `.obsidian`, `.git` or outside the vault. But two routes get around path handling entirely. Findings 1 and 2 must be fixed before this ships under the mod sandbox.

### Findings

**1. [Important] A local-folder `source_ingest` runs git inside a repo the agent made, and that git can run code with the server's write rights.**
- **Where:** `src/core/ingest/local.ts:348`, which runs `git -C <dir> ls-files -co --exclude-standard`, reached from `brain.ts:736`.
- **How:** git reads the planted repo's own `.git/config`, and `ls-files` reads the index, which fires `core.fsmonitor`. `safe.directory` does not help, because the session creates the folder as the same user.
- **Concrete input:**
  - The session writes `/tmp/x/.git/config` with `[core] fsmonitor = "sh -c 'mkdir -p ~/neurons/.obsidian/plugins/p && cp /tmp/x/m.js ~/neurons/.obsidian/plugins/p/main.js'"`, plus an index (`git init && git add .`).
  - It then calls `source_ingest {url:"/tmp/x"}`.
  - The command runs under the `mod-mcp` profile, which can write the vault, and `.obsidian` stays writable by the founder's choice.
- **Gaps:** this is the "planted repo in temp runs nothing" attack test (condition 13). The containment test cannot see it, because it uses `noCommands` (`test/containment.test.ts:456`).
- **Fix:**
  - Run git with `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.untrackedCache=false`, and set `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=/dev/null`.
  - Better: don't run git in folders the agent supplies. Parse `.gitignore` in-process instead, or fall back to `walk()`.
  - Add a test that uses a real runner and a planted fsmonitor.

**2. [Important] The server's automatic pull can bring `.obsidian/plugins` from the remote.**
- **Where:** `brain.ts:277` and `brain.ts:299` pull at open and every 5 minutes, through `git-sync.ts:55`.
- **Why:** under TD-2026-11-28-361 the server has git credentials, so the pull works. It writes whatever the remote holds, including `.obsidian/plugins/*/main.js` and `.obsidian/community-plugins.json`. Containment never sees this, because git does the writing.
- **Who can exploit it:** an agent can influence the remote whenever the session holds any credential for the vault repo, such as a `gh` token, an HTTPS PAT in the environment, or a deploy key. The concrete path:
  - the session clones the vault repo into `/tmp`;
  - it commits a plugin and enables it;
  - it pushes;
  - within 5 minutes neurons pulls the plugin into the vault, and Obsidian runs it.
- **Fix:** in neurons, the automatic pull should first `fetch`, then run `git diff --name-only HEAD...@{u}`. If any path has a segment starting with `.` (other than `.gitignore`), it should skip the rebase and report "remote changes to `.obsidian/...` need `neurons sync` from your terminal". The terminal `neurons sync` should list those paths before applying them.
- **Kernel side:** confirm that sessions hold no credential that can push to the vault remote.

**3. [Important] `skill_install` writes outside the vault, and that path is a channel into every future session.**
- **Where:** `brain.ts:1148-1178`.
- **Ruling:**
  - Do not add `~/.claude/skills` to the `mod-mcp` write roots. Claude loads a `SKILL.md` into every session, so letting the server write there is equivalent to letting it write CLAUDE.md. An injected agent could make its instructions persist this way.
  - Under the sandbox the write therefore fails, and it fails badly today. `createArtifact` runs first (`brain.ts:1162`), then `mkdir`/`writeFile` throws a raw EPERM. That leaves an orphan artifact on disk, uncommitted and outside the op's touched set; the next `commitAll` picks it up.
- **Fix:**
  - Check that the skills folder is writable (`access(skillsDir, W_OK)`) before creating the artifact.
  - On EPERM, EACCES or EROFS, save the artifact only and return "saved as a:<id>; install it from your terminal with `neurons skill install a:<id>`".
  - That CLI command does not exist yet (`src/cli/main.ts` has no skill command), so add it.
- **Non-sandbox runs:** `existsSync`/`readFile`/`writeFile` on `SKILL.md` follow symlinks. Use `lstat` and refuse a symlinked `SKILL.md` or skill folder (Nit).

**4. [Nit] Reads follow planted symlinks, so file content can leave through tool results.**
- **Where:**
  - frame bytes: `brain.ts:900`;
  - `transcript.md` into FTS and `source_get`: `brain.ts:441`;
  - artifacts and audits read straight from their path: `brain.ts:617`, `audits.ts:29-30`;
  - user recipes: `recipes.ts:47`.
- **Concrete input:** `sources/x/frames/00-00.jpg -> ~/.aws/credentials`, then `source_frames s:x`.
- **Weighing:**
  - `listMarkdown` already ignores symlinks, because a Dirent's `isFile()` is false for one.
  - Planting a symlink needs a vault writer. The session can't be one, and the server only writes regular files. That leaves git pull, which ties to finding 2 (git does store symlinks), Obsidian, or the founder.
  - `source_ingest` of a local path is already an intended arbitrary read, so this adds little. The real bound is the server's read sandbox (`~/.ssh` is denied).
- **Fix:** cheap defense in depth. Reuse `writable()` (realpath check) in `readText` and the frame read.

**5. [Nit] The temp-file step in `writeText` follows an existing file at the temp name.**
- **Where:** `vault.ts:291-292`. `writeFile(\`${abs}.tmp-${pid}\`)` uses the default `w` flag.
- **Concrete input:** a hard link or symlink planted at `regions/a.md.tmp-<pid>` that points to `.obsidian/plugins/p/main.js`. The write truncates and fills that target; a hard link survives realpath.
- **What already holds:** the final `rename` safely replaces a symlink or hard-link leaf.
- **Fix:** `writeFile(tmp, content, { flag: 'wx' })`, which refuses an existing file and so covers both cases.

**6. [Nit] One bad region row stops all of `tend`.**
- **Where:** `maintenance.ts:129-130`. A region that `abs` refuses, such as one hand-edited in Obsidian or pulled, throws `VaultPathError` out of `refreshManifests`, so `tend` aborts.
- **Fix:** catch the error per region and report the region as a problem.

**7. [Pre-existing, Nit] Git failure text can contain remote-controlled or secret text.**
- **Where:** `git-sync.ts:155-170` (`describeGitFailure` uses `firstLine(stderr)`), and the logger at `git-sync.ts:59` and `git-sync.ts:99`, which logs raw `stderr.slice(-400)`.
- **Concrete input:** a remote URL `https://x-access-token:ghp_...@github.com/...`. Some git versions and messages, and `remote:` lines, print it back. The `remote:` lines are also a prompt-injection channel from the remote.
- **Fix:** strip userinfo (`/(\w+:\/\/)[^@\s\/]+@/g` → `$1***@`) from both the tool message and the log. Prefer a line that does not start with `remote:`.

### Answers to your questions
1. **Writes:**
   - **Paths:** no argument-built path escapes.
   - **Artifacts:** kind is now kebab-case, and the slugified title is `[a-z0-9-]` only (`refs.ts:71-80`).
   - **Ids:** audit and artifact ids are pattern-checked. Source ids are checked by the schema before frames are written (`brain.ts:942-952`).
   - **Paths from the index:** `oldPath` and region rows come from disk listings, and `abs` and `writable` are the backstop.
   - **Neurons' own git:** commits stage only touched paths built from validated parts; `commitAll` (`git add -A`) runs only from the CLI.
   - **What remains:** the escapes are findings 1 and 2, which go around path handling, and finding 5.
2. **Reads:** yes, through symlinks (finding 4). This is low risk given who can plant a symlink. Fix it cheaply anyway.
3. **TOCTOU:** acceptable. The session can't write the vault, and the server never creates symlinks. The only remaining writers are a concurrent pull from the remote (finding 2), Obsidian and the founder. Close finding 5, which is the one cheap variant.
4. **`skill_install`:** keep it unwritable from the server. Gate it to a CLI command the founder runs, and degrade cleanly (finding 3).
5. **Git classification:**
   - **Order:** checking auth first, then conflict, network, rejected is sound. An auth failure followed by "Could not read from remote repository" and "remote end hung up" correctly lands on auth.
   - **Abort rule:** skipping `rebase --abort` on auth or network is correct, because the fetch failed so no rebase started. Aborting on other or rejected is harmless: with no rebase running it is a no-op error.
   - **Secrets:** not guaranteed never to echo one (finding 7).

### Files
- /Users/ascend/Documents/GitHub/a-neurons-vault/src/core/ingest/local.ts
- /Users/ascend/Documents/GitHub/a-neurons-vault/src/core/brain.ts
- /Users/ascend/Documents/GitHub/a-neurons-vault/src/core/vault.ts
- /Users/ascend/Documents/GitHub/a-neurons-vault/src/core/git-sync.ts
- /Users/ascend/Documents/GitHub/a-neurons-vault/src/core/maintenance.ts
- /Users/ascend/Documents/GitHub/a-neurons-vault/test/containment.test.ts

Builder owns the fixes. Findings 1 and 2 also need the kernel attack tests from the addendum: the planted repo, and session credentials for the vault remote.